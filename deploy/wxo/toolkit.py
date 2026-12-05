"""Inspect or resume a project MCP package upload through the installed ADK."""
import json
import re
import sys
import tempfile
import zipfile
from pathlib import Path
from ibm_watsonx_orchestrate.cli.commands.toolkit.toolkit_controller import ToolkitController
from ibm_watsonx_orchestrate.client.tools.tool_client import ToolClient
from ibm_watsonx_orchestrate.client.utils import instantiate_client


def toolkit_state(client, name):
    matches = client.get_draft_by_name(name)
    if not isinstance(matches, list) or len(matches) > 1:
        raise ValueError('Could not uniquely verify the project toolkit.')
    if not matches:
        return None
    toolkit = matches[0]
    if toolkit.get('tools') is None:
        toolkit['tools'] = []
    if (toolkit.get('name') != name or not toolkit.get('id')
            or toolkit.get('description') != 'Tool Manager synthetic billing discovery and execution'
            or not isinstance(toolkit.get('tools'), list)):
        raise ValueError('The existing toolkit does not match the project toolkit.')
    return toolkit


def main():
    action, name, *args = sys.argv[1:]
    if action not in ('inspect', 'upload') or not re.fullmatch(r'tool_manager_billing_mcp_[a-f0-9]{16}', name):
        raise ValueError('Invalid project toolkit request.')
    client = ToolkitController().get_client()
    toolkit = toolkit_state(client, name)
    if action == 'inspect':
        tools = []
        if toolkit and toolkit['tools']:
            tools = instantiate_client(ToolClient).get_drafts_by_ids(toolkit['tools'])
            if not isinstance(tools, list):
                raise ValueError('Could not verify registered toolkit tools.')
        print(json.dumps({'toolkit': toolkit, 'tools': tools}))
        return
    if not toolkit or len(args) != 1:
        raise ValueError('The project toolkit upload could not be verified.')
    # A complete or partially registered toolkit must never be overwritten.
    # Only resume the package upload that failed before registering any tools.
    if toolkit['tools']:
        raise ValueError('The toolkit already contains tools; upload stopped.')
    bundle = Path(args[0]).resolve(strict=True)
    with tempfile.TemporaryDirectory() as directory:
        archive = Path(directory) / 'toolkit.zip'
        with zipfile.ZipFile(archive, 'w', zipfile.ZIP_DEFLATED) as output:
            for file in bundle.rglob('*'):
                if file.is_file():
                    output.write(file, file.relative_to(bundle))
        client.upload(toolkit_id=toolkit['id'], zip_file_path=str(archive))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # Do not echo SDK exceptions, credentials, or response bodies.
        if 'We are configuring your tool in the background' in str(error):
            print('WxO is configuring the MCP runtime in the background.', file=sys.stderr)
            sys.exit(75)
        print('Could not verify or upload the WxO toolkit; existing resources retained.', file=sys.stderr)
        sys.exit(1)
