// Keep subscription registration references distinct from API-key models.
export function validModel(model) {
  if (typeof model !== "string") return false;
  if (model.startsWith("chatgpt/")) return /^chatgpt\/[0-9a-f]{64}\/[!-~]{1,200}$/.test(model);
  return model.length <= 160 && /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(model);
}

export const provider = model => model.startsWith("chatgpt/") ? "ChatGPT plan" : "OpenRouter";
