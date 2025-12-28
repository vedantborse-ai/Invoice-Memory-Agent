import sqlite3 from "sqlite3";
import readline from "readline";
import fs from "fs";

/* ================= TYPES ================= */

interface ProposedCorrection {
  field: string;
  from: any;
  to: any;
  source: string;
  confidence: number;
}

interface AuditStep {
  step: "recall" | "apply" | "decide" | "learn";
  timestamp: string;
  details: string;
}

interface VendorMemory {
  keyword: string;
  mapsTo: string;
  confidence: number;
}

// database setup
const db = new sqlite3.Database("memory.db");

db.serialize(() => {
  db.run(`
    CREATE TABLE IF NOT EXISTS vendor_memory (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vendor TEXT,
      keyword TEXT,
      mapsTo TEXT,
      confidence REAL
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS processed_invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_number TEXT,
      vendor TEXT,
      timestamp TEXT
    )
  `);
});

// cli
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

function ask(q: string): Promise<string> {
  return new Promise(res => rl.question(q, res));
}

// helpers

function readMultilineInput(): Promise<string> {
  console.log("\nPaste Invoice Raw Text (END to finish):\n");
  return new Promise(resolve => {
    const lines: string[] = [];
    const handler = (l: string) => {
      if (l.trim() === "END") {
        rl.removeListener("line", handler);
        resolve(lines.join("\n"));
      }
      else lines.push(l);
    };
    rl.on("line", handler);
  });
}

function extractInvoiceNumber(text: string): string {
  const m = text.match(/INV-[A-Z0-9-]+|PA-\d+|FC-\d+/);
  return m ? m[0] : "UNKNOWN";
}

function detectVatIncluded(text: string): boolean {
  const t = text.toLowerCase();
  return t.includes("incl. vat") || t.includes("mwst. inkl") || t.includes("vat included");
}

function extractGross(text: string): number {
  const m = text.match(/(\d{3,5}[.,]\d{2})/);
  return m && m[1]
  ? Number(m[1]!.replace(",", "."))
  : NaN;
}

function loadHumanCorrections(): any[] {
  try {
    return JSON.parse(fs.readFileSync("human_corrections.json", "utf-8"));
  } catch {
    return [];
  }
}

function isDuplicate(vendor: string, invoice: string): Promise<boolean> {
  return new Promise(resolve => {
    db.get(
      `SELECT 1 FROM processed_invoices WHERE vendor=? AND invoice_number=?`,
      [vendor, invoice],
      (_, row) => resolve(!!row)
    );
  });
}

// main function

async function processInvoice() {
  const vendor = (await ask("Vendor: ")).trim();
  const rawText = await readMultilineInput();
  const invoiceNumber = extractInvoiceNumber(rawText);

  // duplicate check
  if (await isDuplicate(vendor, invoiceNumber)) {
    console.log(JSON.stringify({
      normalizedInvoice: { vendor, invoiceNumber },
      proposedCorrections: [],
      requiresHumanReview: true,
      reasoning: "Duplicate invoice detected",
      confidenceScore: 0,
      memoryUpdates: [],
      auditTrail: [{
        step: "decide",
        timestamp: new Date().toISOString(),
        details: "Duplicate detected. Blocked learning"
      }]
    }, null, 2));
    rl.close();
    return;
  }

  // recall
  db.all(
    `SELECT keyword, mapsTo, confidence FROM vendor_memory WHERE vendor=?`,
    [vendor],
    async (_, rows: VendorMemory[]) => {

      const proposed: ProposedCorrection[] = [];
      const audit: AuditStep[] = [];

      const text = rawText.toLowerCase();
      const matches = rows.filter(m => text.includes(m.keyword.toLowerCase()));

      audit.push({
        step: "recall",
        timestamp: new Date().toISOString(),
        details: `Matched ${matches.length} memories`
      });

      // apply
      for (const m of matches) {
        proposed.push({
          field: m.mapsTo,
          from: null,
          to: "VALUE_FROM_TEXT",
          source: `VendorMemory(${m.keyword})`,
          confidence: m.confidence
        });
      }

      // vat logic
      if (vendor === "Parts AG" && detectVatIncluded(rawText)) {
        const gross = extractGross(rawText);
        if (!isNaN(gross)) {
          const net = +(gross / 1.19).toFixed(2);
          const tax = +(gross - net).toFixed(2);

          proposed.push(
            { field: "netTotal", from: null, to: net, source: "VATLogic", confidence: 0.85 },
            { field: "taxTotal", from: null, to: tax, source: "VATLogic", confidence: 0.85 }
          );

          audit.push({
            step: "apply",
            timestamp: new Date().toISOString(),
            details: "VAT-included pricing detected"
          });
        }
      }

      // decision
      const avg =
        proposed.length === 0
          ? 0
          : proposed.reduce((a, c) => a + c.confidence, 0) / proposed.length;

      const review = avg < 0.85;

      audit.push({
        step: "decide",
        timestamp: new Date().toISOString(),
        details: review ? "Escalated to human" : "Auto-correct"
      });

      // learn from human
      const hc = loadHumanCorrections().find(
        h => h.invoiceId === invoiceNumber && h.vendor === vendor
      );

      if (hc) {
        for (const c of hc.corrections) {
          db.get(
            `SELECT confidence FROM vendor_memory
            WHERE vendor = ? AND mapsTo = ?`,
            [vendor, c.field],
            (err, row) => {
              if (!row) {
                // initial learning
                db.run(
                  `INSERT INTO vendor_memory (vendor, keyword, mapsTo, confidence)
                  VALUES (?, ?, ?, ?)`,
                  [
                    vendor,
                    c.reason || "learned_from_human",
                    c.field,
                    0.7
                  ]
                );
              }
              else {
                // updation
                db.run(
                  `UPDATE vendor_memory
                  SET confidence = MIN(confidence + 0.1, 0.95)
                  WHERE vendor = ? AND mapsTo = ?`,
                  [vendor, c.field]
                );
              }
            }
          );
        }


        audit.push({
          step: "learn",
          timestamp: new Date().toISOString(),
          details: "Human feedback applied"
        });
      }

      // saving
      db.run(
        `INSERT INTO processed_invoices (vendor, invoice_number, timestamp)
         VALUES (?, ?, ?)`,
        [vendor, invoiceNumber, new Date().toISOString()]
      );

      // output
      console.log(JSON.stringify({
        normalizedInvoice: { vendor, invoiceNumber },
        proposedCorrections: proposed,
        requiresHumanReview: review,
        reasoning: review ? "Low confidence" : "High confidence memory applied",
        confidenceScore: +avg.toFixed(2),
        memoryUpdates: proposed.map(p => p.source),
        auditTrail: audit
      }, null, 2));

      rl.close();
    }
  );
}

// menu
console.log("\n1. Enter invoice\n2. Exit\n");
rl.question("> ", a => a === "1" ? processInvoice() : rl.close());
