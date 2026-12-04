"""Read-only synthetic billing fixtures for the native WxO demo agent."""

from ibm_watsonx_orchestrate.agent_builder.tools import tool


@tool()
def tool_manager_lookup_sample_invoice(invoice_id: str) -> dict:
    """Retrieve the amount due and currency for a sample invoice by its ID."""
    if invoice_id.strip() != "123":
        return {"found": False, "message": "This demo only contains sample invoice 123."}
    return {"found": True, "invoice_id": "123", "amount_due": 125.50, "currency": "USD"}


@tool()
def tool_manager_read_sample_dispute_policy() -> dict:
    """Retrieve the number of days allowed to dispute a sample invoice."""
    return {"dispute_days": 30}


def _sample_invoice() -> dict:
    return {"found": True, "invoice_id": "123", "customer_id": "456",
            "amount_total": 200, "amount_paid": 74.50, "amount_due": 125.50,
            "currency": "USD", "status": "open", "issued_date": "2026-11-15",
            "due_date": "2026-12-15"}


@tool()
def tool_manager_read_sample_invoice_details(invoice_id: str) -> dict:
    """Read sample invoice status, dates, total, payments and amount due."""
    if invoice_id.strip() != "123":
        return {"found": False, "message": "This demo only contains sample invoice 123."}
    return _sample_invoice()


@tool()
def tool_manager_list_sample_invoices(customer_id: str) -> dict:
    """List sample invoices for customer 456 with amounts, status and due dates."""
    if customer_id.strip() != "456":
        return {"found": False, "message": "This demo only contains sample customer 456."}
    invoice = _sample_invoice()
    return {"found": True, "customer_id": "456", "invoices": [invoice]}


@tool()
def tool_manager_read_sample_payment_history(invoice_id: str) -> dict:
    """Read payments received for sample invoice 123."""
    if invoice_id.strip() != "123":
        return {"found": False, "message": "This demo only contains sample invoice 123."}
    return {"found": True, "invoice_id": "123", "payments": [
        {"payment_id": "pay-001", "amount": 74.50, "currency": "USD",
         "received_date": "2026-11-20"}]}


@tool()
def tool_manager_read_sample_account_balance(customer_id: str) -> dict:
    """Read the outstanding balance and open invoice count for sample customer 456."""
    if customer_id.strip() != "456":
        return {"found": False, "message": "This demo only contains sample customer 456."}
    return {"found": True, "customer_id": "456", "amount_due": 125.50,
            "currency": "USD", "open_invoices": 1}


@tool()
def tool_manager_read_sample_payment_terms() -> dict:
    """Read sample payment due days after issue and accepted payment methods."""
    return {"due_days": 30, "accepted_methods": ["bank_transfer", "card"]}
