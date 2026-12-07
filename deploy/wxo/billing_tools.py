"""Read-only synthetic billing fixtures for the native WxO demo agent."""

from ibm_watsonx_orchestrate.agent_builder.tools import tool

_CLIENTS = [{"customer_id": str(456 + index), "name": name} for index, name in enumerate(
    ["Northstar Studio", "Harbor Retail", "Cedar Consulting", "Summit Logistics", "Willow Foods"])]
_INVOICES = []
for index, client in enumerate(_CLIENTS):
    for offset, (total, paid, issued, due) in enumerate([
        (200 + index * 50, 74.5 + index * 10, "2026-11-15", "2026-12-15"),
        (350 + index * 75, 0, "2026-10-15", "2026-11-14"),
        (180 + index * 30, 180 + index * 30, "2026-10-01", "2026-10-31"),
        (500 + index * 100, 200 + index * 25, "2026-12-01", "2026-12-31"),
    ]):
        _INVOICES.append({"invoice_id": str(123 + index * 4 + offset), "customer_id": client["customer_id"],
                          "amount_total": total, "amount_paid": paid, "amount_due": total - paid,
                          "currency": "USD", "status": "paid" if total == paid else "open",
                          "issued_date": issued, "due_date": due})


def _invoice(invoice_id: str):
    return next((invoice for invoice in _INVOICES if invoice["invoice_id"] == invoice_id.strip()), None)


def _not_found(resource: str) -> dict:
    return {"found": False, "message": f"The sample {resource} was not found."}


@tool()
def tool_manager_lookup_sample_invoice(invoice_id: str) -> dict:
    """Retrieve the amount due and currency for a sample invoice by its ID."""
    invoice = _invoice(invoice_id)
    if not invoice:
        return _not_found("invoice")
    return {"found": True, **{key: invoice[key] for key in ("invoice_id", "amount_due", "currency")}}


@tool()
def tool_manager_read_sample_dispute_policy() -> dict:
    """Retrieve the number of days allowed to dispute a sample invoice."""
    return {"dispute_days": 30}


@tool()
def tool_manager_read_sample_invoice_details(invoice_id: str) -> dict:
    """Read sample invoice status, dates, total, payments and amount due."""
    invoice = _invoice(invoice_id)
    return {"found": True, **invoice} if invoice else _not_found("invoice")


@tool()
def tool_manager_list_sample_clients() -> dict:
    """List all sample billing clients with their customer IDs and names."""
    return {"found": True, "clients": _CLIENTS}


@tool()
def tool_manager_list_sample_invoices(customer_id: str) -> dict:
    """List invoices for a specific client/customer ID, or explicitly set customer_id to 'all' for all clients. The selection is required."""
    selected = customer_id.strip()
    if selected != "all" and not any(client["customer_id"] == selected for client in _CLIENTS):
        return _not_found("customer")
    return {"found": True, "customer_id": selected,
            "invoices": [invoice for invoice in _INVOICES if selected == "all" or invoice["customer_id"] == selected]}


@tool()
def tool_manager_read_sample_payment_history(invoice_id: str) -> dict:
    """Read payments received for a sample invoice by its ID."""
    invoice = _invoice(invoice_id)
    if not invoice:
        return _not_found("invoice")
    return {"found": True, "invoice_id": invoice["invoice_id"], "payments": [] if not invoice["amount_paid"] else [
        {"payment_id": "pay-001" if invoice["invoice_id"] == "123" else f'pay-{invoice["invoice_id"]}',
         "amount": invoice["amount_paid"], "currency": "USD",
         "received_date": "2026-11-20" if invoice["invoice_id"] == "123" else invoice["issued_date"]}]}


@tool()
def tool_manager_read_sample_account_balance(customer_id: str) -> dict:
    """Read a sample client's outstanding balance and open invoice count by customer ID."""
    selected = customer_id.strip()
    if not any(client["customer_id"] == selected for client in _CLIENTS):
        return _not_found("customer")
    invoices = [invoice for invoice in _INVOICES if invoice["customer_id"] == selected]
    return {"found": True, "customer_id": selected, "amount_due": sum(invoice["amount_due"] for invoice in invoices),
            "currency": "USD", "open_invoices": sum(invoice["amount_due"] > 0 for invoice in invoices)}


@tool()
def tool_manager_read_sample_payment_terms() -> dict:
    """Read sample payment due days after issue and accepted payment methods."""
    return {"due_days": 30, "accepted_methods": ["bank_transfer", "card"]}
