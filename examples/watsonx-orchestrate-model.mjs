import { createWatsonxOrchestrateModel } from './watsonx-orchestrate-provider.mjs';

export default createWatsonxOrchestrateModel({
  instanceURL: process.env.TOOL_MANAGER_WATSONX_URL,
  apiKey: process.env.TOOL_MANAGER_WATSONX_API_KEY,
  modelId: process.env.TOOL_MANAGER_WATSONX_MODEL,
});
