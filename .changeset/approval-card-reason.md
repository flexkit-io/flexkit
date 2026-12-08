---
'@flexkit/agent-protocol': patch
'@flexkit/studio': patch
---

Approval cards for record changes now show why the agent proposes the change, for example "Price (default) fell 90% (€63.99 → €6.40), past the 30% threshold.", above the before and after values. `AutomationApprovalPreview` has a new optional `reason`; backends that don't send one show the card as before.
