// The Extractor's structured-output schema (JSON Schema for strict structured output).
// Originally from the Contracts flow; owned by the app since December 2026.

export const EXTRACTOR_STRUCTURED_SCHEMA = {
  "additionalProperties": false,
  "properties": {
    "accounting_flags": {
      "description": "Accounting-relevant signals that could impact treatment (e.g., embedded lease, variable consideration, related party)",
      "items": {
        "type": "string"
      },
      "type": "array"
    },
    "arrangement_type": {
      "description": "Type of arrangement (e.g., lease, license, acquisition, service contract)",
      "type": "string"
    },
    "assumptions": {
      "description": "Any facts that were inferred rather than explicitly stated, clearly labeled",
      "type": "string"
    },
    "conflicts": {
      "description": "Any conflicting information between the document and user context",
      "type": "string"
    },
    "documents": {
      "description": "Each document in the bundle",
      "items": {
        "additionalProperties": false,
        "properties": {
          "date": {
            "type": [
              "string",
              "null"
            ]
          },
          "executed_evidence": {
            "description": "Evidence of execution (signatures, dates, or none found)",
            "type": "string"
          },
          "name": {
            "type": "string"
          }
        },
        "required": [
          "name",
          "date",
          "executed_evidence"
        ],
        "type": "object"
      },
      "type": "array"
    },
    "effective_date": {
      "description": "Effective date as stated (ISO if determinable)",
      "type": [
        "string",
        "null"
      ]
    },
    "hosting_or_delivery_model": {
      "enum": [
        "hosted",
        "on-prem",
        "hybrid",
        "unclear"
      ],
      "type": "string"
    },
    "industry": {
      "description": "Industry context, public vs. private entity, reporting framework",
      "type": "string"
    },
    "instrument_features": {
      "description": "For financial instruments: each conversion, redemption, put, call, interest step-up, payment-in-kind, anti-dilution, and settlement term, stated as written with its section reference",
      "type": "string"
    },
    "key_terms": {
      "description": "Key financial and contractual terms (dates, amounts, duration, rates, thresholds)",
      "type": "string"
    },
    "options_and_rights": {
      "description": "Options and rights held by either party, each with its clause",
      "items": {
        "type": "string"
      },
      "type": "array"
    },
    "parties": {
      "description": "Names of the parties involved in the arrangement",
      "items": {
        "type": "string"
      },
      "type": "array"
    },
    "payment_terms": {
      "description": "Payment structure, timing, and any variable or contingent payment elements",
      "type": "string"
    },
    "performance_obligations": {
      "description": "Obligations, deliverables, timing, and whether delivery is over time or at a point in time",
      "type": "string"
    },
    "pricing": {
      "description": "Every fee, as stated",
      "items": {
        "additionalProperties": false,
        "properties": {
          "amount_as_stated": {
            "type": "string"
          },
          "clause": {
            "type": "string"
          },
          "description": {
            "type": "string"
          },
          "type": {
            "enum": [
              "fixed",
              "usage",
              "milestone",
              "bonus",
              "penalty",
              "discount",
              "credit"
            ],
            "type": "string"
          }
        },
        "required": [
          "description",
          "type",
          "amount_as_stated",
          "clause"
        ],
        "type": "object"
      },
      "type": "array"
    },
    "promises": {
      "description": "Every good or service the vendor commits to, including incidental ones",
      "items": {
        "additionalProperties": false,
        "properties": {
          "description": {
            "type": "string"
          },
          "source_doc": {
            "type": "string"
          },
          "source_section": {
            "type": "string"
          }
        },
        "required": [
          "description",
          "source_doc",
          "source_section"
        ],
        "type": "object"
      },
      "type": "array"
    },
    "renewal_terms": {
      "description": "Renewal terms as written",
      "type": [
        "string",
        "null"
      ]
    },
    "rights_options": {
      "description": "Renewal options, termination clauses, purchase options, extension rights, put/call features",
      "type": "string"
    },
    "risk_control": {
      "description": "Who controls the asset or directs the service, transfer of ownership, risk of loss, guarantees",
      "type": "string"
    },
    "roles": {
      "description": "Roles of each party (e.g., lessee, licensor, acquirer)",
      "items": {
        "type": "string"
      },
      "type": "array"
    },
    "stated_term": {
      "description": "Stated contract term as written",
      "type": "string"
    },
    "termination_terms": {
      "description": "Termination terms as written",
      "type": [
        "string",
        "null"
      ]
    },
    "user_facts_restated": {
      "description": "The user-supplied facts, normalized and kept separate from document facts",
      "type": "string"
    },
    "variable_elements": {
      "description": "Bonuses, penalties, earnouts, contingent consideration, price concessions",
      "type": "string"
    }
  },
  "required": [
    "parties",
    "arrangement_type",
    "key_terms",
    "accounting_flags",
    "documents",
    "effective_date",
    "stated_term",
    "renewal_terms",
    "termination_terms",
    "payment_terms",
    "promises",
    "pricing",
    "options_and_rights",
    "hosting_or_delivery_model",
    "user_facts_restated"
  ],
  "type": "object"
} as const;
