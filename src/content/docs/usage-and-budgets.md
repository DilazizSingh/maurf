---
title: "Usage, costs and budgets for AI models in Maurf"
h1: "Usage, costs and budgets"
description: "See what every AI request costs in Maurf: tokens and cost in the chat, a usage view with charts, and daily, monthly or per-run budgets."
section: "Models"
order: 12
summary: "Track tokens and cost per request, and set budgets that warn you or stop new requests."
updated: 2026-12-09
---

Because you bring your own API key, you pay your provider directly. Maurf helps you see and control that spending.

## In the chat

Every chat shows the model, how much of its context window is used, and the tokens, cached tokens and cost of the conversation so far.

## The usage view

Run **Open usage and costs** from the command palette. You get totals, a chart of cost or tokens per day, week or month, and breakdowns by provider, model and project.

Maurf records one entry per model request: provider, model, project folder, task, mode, token counts, time taken and whether it worked. It **never** records a prompt, a reply or a key. Records are kept in a local database on your computer and are never sent anywhere.

### Where prices come from

Costs are worked out from prices per million tokens, best source first: a price you set yourself, then the price the provider publishes (OpenRouter's model list), then Maurf's built-in table. Models on your own machine cost nothing. If no price is known, the cost stays empty; Maurf never guesses.

## Budgets

Set limits in dollars:

- **Daily and monthly** budgets, for all projects, for one project, or for one provider.
- **Per run** budgets for [Mission Control](/docs/mission-control/) runs. Every model request in the run is checked against it before it is sent.

For each budget, choose whether reaching it only **warns** you or **stops** new requests, and at what percentage you want to hear about it first. You can also choose how many days of records to keep.

## Teams

A team can recommend budgets in `.maurf/models.toml`. Each person decides whether to accept them. See [team setup](/docs/team-setup/).
