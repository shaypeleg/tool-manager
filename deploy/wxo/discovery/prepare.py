from typing import Any
from pydantic import BaseModel, Field
from ibm_watsonx_orchestrate.flow_builder.flows import Flow, flow
from ibm_watsonx_orchestrate.flow_builder.flows.constants import START, END

class DiscoveryInput(BaseModel):
    id: str
    version: str

class DiscoveryOutput(BaseModel):
    payload: Any

@flow(name="tool_manager_discovery_prepare", description="Read-only bridge to the existing hosted synthetic Tool Manager prepare_tool tool.", input_schema=DiscoveryInput, output_schema=DiscoveryOutput)
def build_discovery(aflow: Flow) -> Flow:
    discovery = aflow.tool(tool="tool_manager_billing_mcp_acb78ef0fc7fe876:prepare_tool:87a0145e-80ef-4c2d-8020-5a82ea2bc2cd", name="discovery", input_schema=DiscoveryInput, output_schema=dict)
    discovery.map_input("id", "flow.input.id")
    discovery.map_input("version", "flow.input.version")
    aflow.sequence(START, discovery, END)
    aflow.map_output("payload", 'flow["discovery"].output')
    return aflow
