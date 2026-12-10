---
title: "Local models in Maurf: Ollama, LM Studio and MLX"
h1: "Local models: Ollama, LM Studio and MLX"
description: "Run Maurf's AI coding agent on local models with Ollama, LM Studio or MLX. Free to use, no API key, and your code never leaves your computer. Setup steps and tips."
section: "Models"
order: 11
summary: "Run the agent on models on your own computer: free, no key, and your code stays on your machine."
updated: 2026-12-09
---

A local model runs on your own computer. Maurf talks to it over a local address, so prompts and code never leave your machine, there is no API key, and there is no per-request cost. The trade-off is speed and quality: local models depend on your hardware, and smaller ones are weaker at long agent tasks than the best cloud models.

Maurf supports three local servers out of the box, plus any OpenAI-compatible server.

| Server | Default address in Maurf | Get it |
|---|---|---|
| Ollama | `http://localhost:11434/v1` | [ollama.com/download](https://ollama.com/download) |
| LM Studio | `http://localhost:1234/v1` | [lmstudio.ai](https://lmstudio.ai/docs/basics/server) |
| MLX (Apple Silicon) | `http://127.0.0.1:8080/v1` | [mlx-lm server](https://github.com/ml-explore/mlx-lm/blob/main/mlx_lm/SERVER.md) |

## Ollama

1. Install Ollama from [ollama.com/download](https://ollama.com/download). It runs a local server in the background.
2. Download a model in a terminal, for example a coding model: `ollama pull qwen2.5-coder`. Ollama's library lists the available models and their sizes.
3. In Maurf, open **AI → Models & API Keys**, choose **Ollama**, check the address and enter the model id exactly as Ollama shows it (`ollama list`).
4. Pick the model in the selector next to **Send**.

## LM Studio

1. Install [LM Studio](https://lmstudio.ai/) and download a model from inside the app.
2. Start LM Studio's local server (see [LM Studio's server docs](https://lmstudio.ai/docs/basics/server)) with the model loaded.
3. In Maurf, choose **LM Studio**, keep the default address unless you changed the port, and enter the model id.

## MLX

On a Mac with Apple Silicon, [mlx-lm](https://github.com/ml-explore/mlx-lm) runs models efficiently on the GPU. Start its OpenAI-compatible server, then choose **MLX** in Maurf and enter the model id.

## Any other local server

Choose **OpenAI Compatible** and enter the server's base URL and model id. A key is optional.

## Tips for local models

- **Agent mode needs tool calling.** Agents read files and run commands through tools. Pick a model that supports tool use; models trained for coding usually do.
- **Context matters.** A small context window limits how much code the agent can read at once. Maurf trims each request to fit, but more room gives better answers.
- **Mix local and cloud.** Use a local model for tests, docs and quick questions, and a cloud model for the hard parts. In [Mission Control](/docs/mission-control/) every agent can run on a different model.
- **Local means local.** Requests to a local model go only to the address you set. Usage is recorded at zero cost in the [usage view](/docs/usage-and-budgets/).

If Maurf says it "can't reach" the server, see [troubleshooting](/docs/troubleshooting/#a-local-model-cant-be-reached).
