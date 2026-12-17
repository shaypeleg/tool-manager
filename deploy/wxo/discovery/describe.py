from typing import Any
from pydantic import BaseModel, Field
from ibm_watsonx_orchestrate.flow_builder.flows import Flow, flow
from ibm_watsonx_orchestrate.flow_builder.flows.constants import START, END

class DiscoveryInput(BaseModel):
    id: str
    version: str

class DiscoveryOutput(BaseModel):
    payload: Any

@flow(name="tool_manager_discovery_describe", description="Read-only bridge to the existing hosted synthetic Tool Manager describe_tool tool.", input_schema=DiscoveryInput, output_schema=DiscoveryOutput)
def build_discovery(aflow: Flow) -> Flow:
    discovery = aflow.tool(tool="tool_manager_billing_mcp_acb78ef0fc7fe876:describe_tool:31cce70c-0cb2-4bcd-8bff-aafd43875543", name="discovery", input_schema=DiscoveryInput, output_schema=dict)
    discovery.map_input("id", "flow.input.id")
    discovery.map_input("version", "flow.input.version")
    aflow.sequence(START, discovery, END)
    aflow.map_output("payload", 'flow["discovery"].output')
    return aflow
