---
title: "Bring your own API key: how BYOK works and why it matters"
h1: "Bring your own API key: how it works and why it matters"
description: "BYOK means an AI tool uses your own API key with a model provider instead of reselling access. How it works, what it costs, how to keep keys safe."
published: 2026-12-09
tags: ["models", "byok", "privacy"]
---

**Bring your own API key (BYOK) means an AI tool uses your own account with a model provider, instead of reselling model access to you.** You create a key at OpenAI, Anthropic, Google, OpenRouter or another provider, paste it into the tool, and the provider bills you directly for what you use.

It sounds like a small setup detail. It changes who you pay, what you pay, which models you can use and where your code goes.

## How BYOK works

There are two ways an AI coding tool can give you access to models:

1. **Resold access.** The tool has its own provider accounts. Your requests go through the tool's servers, and you pay the tool, usually a subscription with usage limits.
2. **Bring your own key.** You have the provider account. The tool sends requests with your key, ideally straight from your computer to the provider.

With BYOK in a desktop app like Maurf, a request looks like this:

1. You type a prompt. The app builds a request: your prompt, the conversation, and the code the agent needs.
2. The app reads your key from your operating system's keychain.
3. It sends the request over HTTPS directly to the provider's API.
4. The provider answers and bills your account for the tokens used.

There is no server in the middle. The tool's makers never see your prompts, your code or your key.

## Why it matters

### You pay the provider's price

There's no markup and no subscription tier deciding which models you may use. Your bill is the provider's published price for the tokens you used. For light users that is often cheaper than a subscription; for heavy users it's at least transparent.

### You choose the model, per task

With your own keys you can use any model your provider offers on the day it launches, and mix providers. That matters most for agents: a strong coding model for the hard part, a cheaper model for planning, a fast or local model for tests. We cover the cost side in [how to cut AI coding costs](/blog/cut-ai-coding-costs-model-per-role/).

### Your data goes to one place

Your code goes to the provider you chose, under your agreement with them, and nowhere else. You can pick a provider whose data policy you trust, or run a local model so nothing leaves your machine.

### No lock-in

If a tool disappears or changes its pricing, your provider accounts and keys still work everywhere else.

## The trade-offs

BYOK isn't free of friction:

- **Setup.** You create an account and a key, and usually add a payment method or prepaid credit. API billing is typically separate from a chat subscription such as ChatGPT Plus or Claude Pro.
- **Spend is on you.** An agent loop can send many requests. Without limits, a long session can cost more than you expect. Set budgets in the tool and spending limits at the provider.
- **Rate limits.** New API accounts often start with low limits that grow with usage.
- **Several bills** if you use several providers. A gateway like OpenRouter can put many providers behind one key and one bill.

## How to keep your keys safe

- **Store keys in the OS keychain**, not in config files or shell history. A good tool does this for you; Maurf uses the macOS Keychain, the Windows Credential Manager, or a user-only file on Linux.
- **Never commit a key.** Keep `.env` files in `.gitignore`. If a key ever lands in a repository, revoke it immediately; rewriting history isn't enough.
- **Set a spending limit** at the provider, if it offers one, as a backstop.
- **Use separate keys** per tool or project, so you can revoke one without breaking the rest.
- **Rotate keys** you no longer trust, and delete ones you don't use.
- **Check the tool masks keys** in logs, crash reports and exports.

## Where to get keys

Every provider issues keys from its own console. Maurf's [models and API keys guide](/docs/models-and-api-keys/) has direct links for OpenAI, Anthropic, Google Gemini, xAI, Cerebras, Groq, DeepSeek, Mistral, OpenRouter and NVIDIA NIM.

## BYOK without a key: local models

The purest form of BYOK is bringing your own model. Tools like Ollama, LM Studio and MLX run open models on your own computer, and a BYOK-friendly IDE can connect to them like any other provider. No key, no bill, and your code never leaves your machine. See [local models in Maurf](/docs/local-models/).

## The short version

BYOK puts you in charge of the three things that matter most with AI coding tools: which models you use, what you pay, and where your code goes. Maurf is built around it: there is no Maurf account and no Maurf server, and keys live in your OS keychain. [Download Maurf](/download/) and paste your first key, or [try the demo](/demo/) without one.
