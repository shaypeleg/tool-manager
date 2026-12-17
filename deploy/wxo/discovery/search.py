from typing import Any
from pydantic import BaseModel, Field
from ibm_watsonx_orchestrate.flow_builder.flows import Flow, flow
from ibm_watsonx_orchestrate.flow_builder.flows.constants import START, END

class DiscoveryInput(BaseModel):
    query: str = Field(max_length=2000)

class DiscoveryOutput(BaseModel):
    payload: Any

@flow(name="tool_manager_discovery_search", description="Read-only bridge to the existing hosted synthetic Tool Manager search_tools tool.", input_schema=DiscoveryInput, output_schema=DiscoveryOutput)
def build_discovery(aflow: Flow) -> Flow:
    discovery = aflow.tool(tool="tool_manager_billing_mcp_acb78ef0fc7fe876:search_tools:44e8e515-801b-492a-94d7-31e83834f03a", name="discovery", input_schema=DiscoveryInput, output_schema=dict)
    discovery.map_input("query", "flow.input.query")
    aflow.sequence(START, discovery, END)
    aflow.map_output("payload", 'flow["discovery"].output')
    return aflow
