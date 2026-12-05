"""Read WxO draft and published references through the installed ADK."""
import json
import sys
from ibm_watsonx_orchestrate.cli.commands.agents.agents_controller import AgentsController
from ibm_watsonx_orchestrate.cli.commands.toolkit.toolkit_controller import ToolkitController
from ibm_watsonx_orchestrate.client.utils import get_current_env_url


def reference_fields(agent):
    return {key: agent.get(key) for key in (
        'id', 'name', 'kind', 'description', 'tools', 'collaborators', 'toolkits',
        'plugins', 'points_to', 'llm', 'version_label', 'environments'
    )}


try:
    controller = AgentsController()
    native = controller.get_native_client()
    agents = []
    environment_names = {'live'}
    for kind, client in [('native', native), ('external', controller.get_external_client()),
                         ('assistant', controller.get_assistant_client())]:
        values = client.get()
        if not isinstance(values, list):
            raise ValueError('Invalid agents response')
        for value in values:
            item = reference_fields(value)
            item['kind'] = kind
            if kind == 'native':
                environments = native.get_environments_for_agent(value['id'])
                if not isinstance(environments, list):
                    raise ValueError('Invalid environments response')
                item['environments'] = environments
                environment_names.update(env['name'] for env in environments if env['name'] != 'draft')
            agents.append(item)
    releases = []
    for name in sorted(environment_names):
        if not name.replace('_', '').replace('-', '').isalnum():
            raise ValueError('Invalid environment name')
        values = native._get(f'{native.base_endpoint}/environment/{name}/releases?include_hidden=true')
        if not isinstance(values, list):
            raise ValueError('Invalid releases response')
        releases.extend({**reference_fields(value), 'environment': name} for value in values)
    toolkits = ToolkitController().get_client().get()
    if not isinstance(toolkits, list):
        raise ValueError('Invalid toolkits response')
    print(json.dumps({'environmentUrl': get_current_env_url(), 'agents': agents, 'releases': releases,
                      'toolkits': [{key: value.get(key) for key in ('id', 'name', 'description', 'tools')} for value in toolkits]}))
except Exception:
    print('Could not verify WxO draft and published references; cleanup stopped.', file=sys.stderr)
    sys.exit(1)
