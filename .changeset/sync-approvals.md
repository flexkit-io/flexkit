---
'@flexkit/agent-protocol': patch
'@flexkit/studio': patch
---

Approvals gain the `sync` kind: the Flexkit Agent asks before it changes a two-way sync connection with a system such as Shopify, for example saving the field mapping and starting the first sync, or pausing and resuming it. The review card marks these with a **Sync** badge, takes its title from the approval's summary and shows what the change does, such as creating or deleting records in the other system, followed by the mapping. Studios older than this release show the summary as the title and the rest under **Action details**.
