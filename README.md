# 🧠 Invoice Memory Agent — Memory-Driven Learning Layer

## 📌 Overview

This project implements a **memory-driven learning layer** for invoice automation systems.  
It sits **on top of extracted invoice data** (OCR/extraction assumed) and focuses on **learning from past human corrections** to improve automation accuracy over time.

The system is **explainable, auditable, and deterministic**, using confidence-based heuristics rather than machine learning models.

---

## 🎯 Problem Statement

In real-world invoice processing:

- The same vendors repeat similar formats
- The same corrections are applied again and again
- Traditional systems treat each invoice as new and **do not learn**

This project solves that problem by introducing a **persistent memory layer** that:

- Stores reusable vendor-specific insights
- Applies them to future invoices
- Improves confidence over time
- Avoids bad or duplicate learning
- Provides a full audit trail for every decision

---

## 🧱 Architecture Overview

The system follows a **four-stage agent loop**:

1. **Recall** – Retrieve relevant memory for the invoice context  
2. **Apply** – Suggest corrections based on memory and heuristics  
3. **Decide** – Auto-correct or escalate to human review based on confidence  
4. **Learn** – Reinforce or create memory based on human outcomes  

All decisions are **logged and explainable**.

---

## 🧠 Memory Types Implemented

### 1️⃣ Vendor Memory
Stores vendor-specific patterns such as:
- Field mappings (e.g., `Leistungsdatum → serviceDate`)
- VAT behavior (e.g., prices include VAT)
- Description → SKU mappings

**Stored in SQLite (`vendor_memory` table)** with a confidence score.

---

### 2️⃣ Correction Memory
Repeated corrections increase confidence over time.
- First occurrence → memory insertion
- Repeated approvals → confidence reinforcement
- Low confidence → human escalation

This is modeled via **confidence evolution** on vendor memory entries.

---

### 3️⃣ Resolution Memory
Human decisions (approved/rejected) are ingested via a structured log (`human_corrections.json`) and used to:
- Create new memory
- Reinforce existing memory
- Prevent learning from rejected or duplicate invoices

---

## ⚖️ Decision Logic

- Memory is always applied **before** a final decision
- Low-confidence suggestions are **never auto-applied**
- A confidence threshold (`0.85`) determines:
  - Auto-correct
  - Human review
- Duplicate invoices are blocked from learning

All decisions are accompanied by **explicit reasoning**.

---

## 🧾 Output Contract

For every invoice, the system outputs the following JSON structure:

```json
{
  "normalizedInvoice": { "...": "..." },
  "proposedCorrections": [],
  "requiresHumanReview": true,
  "reasoning": "Explanation of decision",
  "confidenceScore": 0.0,
  "memoryUpdates": [],
  "auditTrail": [
    {
      "step": "recall|apply|decide|learn",
      "timestamp": "...",
      "details": "..."
    }
  ]
}

