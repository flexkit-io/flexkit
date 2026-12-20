---
'@flexkit/agent-protocol': patch
---

`AgentChatMessage` has a new optional `modelId`: the model, or the local agent, that wrote a reply. Older API responses leave it out.
