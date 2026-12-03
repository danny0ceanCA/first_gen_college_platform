# Responses Overview

Source: [OpenAI Responses overview](https://developers.openai.com/api/reference/responses/overview)

Reference supplied by Daniel on November 5, 2026, for consultation when working on Origen's live conversation and backend research integration. This saved excerpt is a reference snapshot; consult the current official documentation before changing API contracts.

> For the complete documentation index, see [llms.txt](https://developers.openai.com/llms.txt). Markdown versions of documentation pages are available by appending `.md` to the page URL.

OpenAI's most advanced interface for generating model responses. Supports
text and image inputs, and text outputs. Create stateful interactions
with the model, using the output of previous responses as input. Extend
the model's capabilities with built-in tools for file search, web search,
computer use, and more. Allow the model access to external systems and data
using function calling.

Related guides:

- [Quickstart](https://developers.openai.com/docs/quickstart?api-mode=responses)
- [Text inputs and outputs](https://developers.openai.com/docs/guides/text?api-mode=responses)
- [Image inputs](https://developers.openai.com/docs/guides/images?api-mode=responses)
- [Structured Outputs](https://developers.openai.com/docs/guides/structured-outputs?api-mode=responses)
- [Function calling](https://developers.openai.com/docs/guides/function-calling?api-mode=responses)
- [Conversation state](https://developers.openai.com/docs/guides/conversation-state?api-mode=responses)
- [WebSocket mode](https://developers.openai.com/docs/guides/websocket-mode)
- [Extend the models with tools](https://developers.openai.com/docs/guides/tools?api-mode=responses)

## Related Live guidance

Consult these alongside the Responses overview when changing the voice integration:

- [Delegation and tools in GPT-Live](https://developers.openai.com/api/docs/guides/live-delegation)
- [Prompting GPT-Live](https://developers.openai.com/api/docs/guides/live-prompting)
- [Managing GPT-Live sessions](https://developers.openai.com/api/docs/guides/live-conversations)
- [Voice server controls](https://developers.openai.com/api/docs/guides/voice-server-controls?api=live)
- [Starting a Live session](https://developers.openai.com/api/docs/guides/live)
- [Migrating and validating a voice integration](https://developers.openai.com/api/docs/guides/live-migration)
- [GPT-Live-1.1 model](https://developers.openai.com/api/docs/models/gpt-live-1.1)
- [GPT-Live-1 model](https://developers.openai.com/api/docs/models/gpt-live-1)
- [Model deprecation dates](https://developers.openai.com/api/docs/deprecations)

Origen's priority is natural, warm conversation while research happens in the background. Review the current implementation and these references together; the standalone Responses API and Live's managed Responses delegation do not have interchangeable event contracts.

## Comparing GPT-Live versions

OpenAI announced the retirement of `gpt-live-1` on December 1, 2026, with shutdown on June 1, 2027. Both versions use the Live sessions endpoint. OpenAI reports better transcription and more consistent accent and voice across languages for 1.1. Its published active and eligible WebRTC standby rates match version 1. Each model has its own concurrent-session limit. [Model 1.1](responses/pages/api/docs/models/gpt-live-1.1.md) · [Model 1](responses/pages/api/docs/models/gpt-live-1.md) · [Deprecations](responses/pages/api/docs/deprecations.md)

For Origen's local comparison, give both models the same introduction, language, voice, listening policy and backend capabilities. Express the handoff and its exceptions in ordinary language for 1.1. Use the legacy `<|SpawnThinking|>` wording for version 1. Both accept the same context events. Verify a lookup with the backend event, its spoken answer with the assistant transcript, and audible delivery with the audio. [Prompting](responses/pages/api/docs/guides/live-prompting.md) · [Session events](responses/pages/api/docs/guides/live-conversations.md) · [Migration validation](responses/pages/api/docs/guides/live-migration.md)

## Local documentation library

See the [Responses documentation library](responses/README.md) for the official Markdown snapshot workflow, including the Python Responses reference. The library contains downloaded official pages; consult its manifest for sources and retrieval dates.
