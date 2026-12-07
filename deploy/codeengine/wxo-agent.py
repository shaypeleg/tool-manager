"""Register the client runtime separately from the existing hosted billing agent."""
import json
import os
import sys
from ibm_watsonx_orchestrate.cli.commands.agents.agents_controller import AgentsController
from ibm_watsonx_orchestrate.client.utils import get_current_env_url

try:
    if get_current_env_url().rstrip('/') != os.environ['TOOL_MANAGER_WATSONX_URL'].rstrip('/'):
        raise ValueError('The ADK profile differs from the configured WxO instance.')
    client = AgentsController().get_external_client()
    name = 'tool_manager_client_codeengine'
    url = os.environ['TOOL_MANAGER_PUBLIC_ORIGIN'] + '/v1/chat/completions'
    matches = client.get_draft_by_name(name)
    expected_id = os.environ.get('TOOL_MANAGER_WATSONX_TRACE_AGENT_ID')
    if not isinstance(matches, list) or len(matches) > 1:
        raise ValueError('Could not uniquely identify the client agent.')
    if matches and (not matches[0].get('id') or not (
            matches[0].get('api_url') == url or (
                matches[0].get('api_url') == '<hidden>' and matches[0]['id'] == expected_id))):
        raise ValueError('An agent with this name belongs to another deployment.')
    spec = {'spec_version': 'v1', 'kind': 'external', 'name': name, 'title': 'Tool Manager client (Code Engine)',
            'description': 'Tool Manager client with MCP discovery and direct UTCP execution.',
            'provider': 'external_chat', 'api_url': url, 'auth_scheme': 'BEARER_TOKEN',
            'auth_config': {'token': os.environ['TOOL_MANAGER_EXTERNAL_AGENT_TOKEN']},
            'chat_params': {'sendHistory': True, 'stream': False}, 'config': {'hidden': False, 'enable_cot': False}}
    if matches:
        client.update(matches[0]['id'], spec)
        expected_id = matches[0]['id']
    else:
        created = client.create(spec)
        expected_id = created.get('id') if isinstance(created, dict) else None
    records = client.get_draft_by_name(name)
    if len(records) != 1 or not records[0].get('id') or not (
            records[0].get('api_url') == url or (
                records[0].get('api_url') == '<hidden>' and records[0]['id'] == expected_id)):
        raise ValueError('Client registration could not be verified.')
    print(json.dumps({'agentId': records[0]['id']}))
except Exception as error:
    status = getattr(getattr(error, 'response', None), 'status_code', None)
    print(f'Could not register the client tracing identity ({type(error).__name__}, HTTP {status}); existing hosted agents were not changed.', file=sys.stderr)
    sys.exit(1)
