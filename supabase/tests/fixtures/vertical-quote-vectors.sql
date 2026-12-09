-- Read by the planner and its SQL twin. Amounts include the residual cent on the untouched line.
create temp table vertical_vectors as select $vectors$
{
  "pricing": {
    "input": {
      "params": {
        "sale_coefficient_fo": 1,
        "sale_coefficient_mo": 1,
        "discount_amount_cents": 5,
        "discount_bp": 0,
        "rounding_mode": "down",
        "rounding_step_cents": 10,
        "reverse_charge": false,
        "labor_split_enabled": false
      },
      "items": [
        {
          "id": "00000000-0000-4000-8000-000000000001",
          "item_type": "line",
          "parent_id": null,
          "quantity": 26,
          "unit_price_ht_cents": 0,
          "k_fo": 1,
          "h_mo_per_unit": null,
          "h_mo_atelier_per_unit": null,
          "h_mo_chantier_per_unit": null,
          "h_mo_majoration": 1,
          "k_mo": 1,
          "k_mo_atelier": null,
          "k_mo_chantier": null,
          "labor_rate_cents": null,
          "labor_rate_atelier_cents": null,
          "labor_rate_chantier_cents": null,
          "pricing_status": "priced",
          "tax_rate_bp": 2000,
          "unit_code": null,
          "imposed_pu_ht_cents": 2
        },
        {
          "id": "00000000-0000-4000-8000-000000000002",
          "item_type": "line",
          "parent_id": null,
          "quantity": 1,
          "unit_price_ht_cents": 0,
          "k_fo": 1,
          "h_mo_per_unit": null,
          "h_mo_atelier_per_unit": null,
          "h_mo_chantier_per_unit": null,
          "h_mo_majoration": 1,
          "k_mo": 1,
          "k_mo_atelier": null,
          "k_mo_chantier": null,
          "labor_rate_cents": null,
          "labor_rate_atelier_cents": null,
          "labor_rate_chantier_cents": null,
          "pricing_status": "priced",
          "tax_rate_bp": 2000,
          "unit_code": null,
          "imposed_pu_ht_cents": 11
        }
      ]
    },
    "before": [
      50,
      41,
      9
    ],
    "after": [
      80,
      70,
      10
    ],
    "quantity": 38
  },
  "history": {
    "block": {
      "job_id": "f02d0000-0000-4000-8000-000000000011",
      "item_ids": [
        "f02d0000-0000-4000-8000-000000000012",
        "f02d0000-0000-4000-8000-000000000013"
      ],
      "quantity": 12.2,
      "protective": 2,
      "printed_gap": 5
    },
    "cases": [
      {
        "incoming": null,
        "native": [],
        "kept": 1,
        "ambiguous": false
      },
      {
        "incoming": "f02d0000-0000-4000-8000-000000000011",
        "native": [],
        "kept": 0,
        "ambiguous": false
      },
      {
        "incoming": null,
        "native": [
          {
            "job_id": "f02d0000-0000-4000-8000-000000000011",
            "ids": [
              "f02d0000-0000-4000-8000-000000000012",
              "f02d0000-0000-4000-8000-000000000013"
            ]
          }
        ],
        "kept": 0,
        "ambiguous": false
      },
      {
        "incoming": null,
        "native": [
          {
            "job_id": "f02d0000-0000-4000-8000-000000000011",
            "ids": [
              "f02d0000-0000-4000-8000-000000000012"
            ]
          }
        ],
        "kept": 0,
        "ambiguous": true
      },
      {
        "incoming": null,
        "native": [
          {
            "job_id": "f02d0000-0000-4000-8000-000000000012",
            "ids": [
              "f02d0000-0000-4000-8000-000000000012",
              "f02d0000-0000-4000-8000-000000000013"
            ]
          }
        ],
        "kept": 1,
        "ambiguous": false
      }
    ]
  },
  "quantity": [
    [
      null,
      0,
      25.3,
      26
    ],
    [
      null,
      12.2,
      25.3,
      38
    ],
    [
      null,
      12.2,
      27.3,
      40
    ],
    [
      null,
      12.2,
      0,
      13
    ],
    [
      40,
      12.2,
      25.3,
      40
    ]
  ]
}
$vectors$::jsonb doc;
