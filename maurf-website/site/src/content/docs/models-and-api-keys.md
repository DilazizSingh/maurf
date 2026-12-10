---
title: "Models and API keys: how to connect every provider"
h1: "Models and API keys"
description: "Get an API key for OpenAI, Anthropic, Gemini, xAI, Groq, DeepSeek, Mistral, Cerebras, OpenRouter or NVIDIA NIM, use free models, and pick a model."
section: "Models"
order: 10
summary: "Where to get a key for each provider, free options, and how to choose a model for each job."
updated: 2026-12-09
---

Maurf works with your own accounts at AI providers. You create an API key on the provider's site, paste it into Maurf, and pay the provider directly for what you use. Maurf adds no markup and never sees your requests. If you would rather not use a cloud provider at all, run a [local model](/docs/local-models/).

## Add a key in Maurf

1. Open the AI panel (<kbd>⌘</kbd>+<kbd>I</kbd> on macOS, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>I</kbd> on Windows and Linux).
2. Choose **Add API Key**, or open **AI → Models & API Keys**.
3. Pick the provider, paste the key and press **Test connection**. You'll see whether the key works, or a clear "Invalid key" or "Can't reach" message.
4. Choose a model in the model selector next to **Send**.

Keys are stored in the macOS Keychain, the Windows Credential Manager, or a user-only (`0600`) file on Linux. Saved keys are tested once at launch: if a provider rejects a key, its models disappear from the picker and Maurf switches to another connected model and tells you why.

## Where to get a key

| Provider | Kind | Get a key |
|---|---|---|
| OpenAI | Cloud | [platform.openai.com/api-keys](https://platform.openai.com/api-keys) |
| Anthropic | Cloud | [console.anthropic.com/settings/keys](https://console.anthropic.com/settings/keys) |
| Google Gemini | Cloud | [aistudio.google.com/apikey](https://aistudio.google.com/apikey) |
| xAI | Cloud | [console.x.ai](https://console.x.ai/) |
| Cerebras | Cloud | [cloud.cerebras.ai](https://cloud.cerebras.ai/) |
| Groq | Cloud | [console.groq.com/keys](https://console.groq.com/keys) |
| DeepSeek | Cloud | [platform.deepseek.com/api_keys](https://platform.deepseek.com/api_keys) |
| Mistral | Cloud | [console.mistral.ai/api-keys](https://console.mistral.ai/api-keys/) |
| OpenRouter | Gateway | [openrouter.ai/keys](https://openrouter.ai/keys) |
| NVIDIA NIM | Gateway | [build.nvidia.com/settings/api-keys](https://build.nvidia.com/settings/api-keys) |
| Any OpenAI-compatible server | Custom | Base URL, model id and an optional key |

Most providers ask you to add a payment method or prepaid credit before their API works, even if you already pay for their chat app. API usage and a chat subscription are usually billed separately.

## Free options

- **Local models** with Ollama, LM Studio or MLX cost nothing per request and keep your code on your machine. See [local models](/docs/local-models/).
- **OpenRouter** lists some models at no cost, usually with rate limits. In Maurf's model picker they carry a **Free** badge.
- **NVIDIA NIM** offers free access to many hosted models for development, also marked **Free**.

Free tiers change often and have their own limits and data policies, so check the provider's page before you rely on one.

## Choose a model

There is no single best model. Pick per job:

- **Hard coding work** (a tricky bug, a feature across many files): your strongest coding model.
- **Planning and review:** a model good at reasoning. It reads more than it writes, so a mid-priced model often does well.
- **Tests, docs, renames and boilerplate:** a fast, cheap or local model.
- **Questions about your code in Ask mode:** a fast model with a large context window.

You don't have to decide every time:

- **Auto model routing** picks a connected model for each request from the kind of work it is and your rules for that kind. A model that can't do the job, for example one with too small a context window or no tool support, is passed over.
- **A model per agent:** in [Mission Control](/docs/mission-control/) and in [custom agents](/docs/custom-agents/), each agent can prefer a model or a kind of model ("coding", "reasoning" or "fast").
- **Compare models:** run the command **Compare models** to send one prompt to several models side by side. An optional AI judge reads the answers without knowing which model wrote which.
- **Scoreboard:** Maurf keeps a local record of how models did in comparisons and agent tasks (speed, cost, whether tests passed afterwards), without storing prompts or answers.

To keep spending in check, set budgets in the [usage view](/docs/usage-and-budgets/).

## Custom endpoints

Choose **OpenAI Compatible** to connect any server that speaks the OpenAI Chat Completions API: a self-hosted model, an internal gateway or a provider not listed above. Enter its base URL, the model id and, if it needs one, a key.
