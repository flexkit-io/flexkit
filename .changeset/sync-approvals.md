---
'@flexkit/agent-protocol': patch
'@flexkit/studio': patch
---

Approvals gain the `sync` kind: the Flexkit Agent asks before it changes a two-way sync connection with a system such as Shopify, for example saving the field mapping and starting the first sync, or pausing and resuming it. The review card marks these with a **Sync** badge, takes its title from the approval's summary and lists the change under its details. Studios older than this release show such an approval with the summary as its title.
