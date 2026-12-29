# @flexkit/studio

## 0.3.15

### Patch Changes

- b8fab79: The agent's suggested next message now appears in the composer itself, in place of the button under the reply. Press Tab, or click "Tab to use", to turn it into your message, then edit it or press Enter to send it. If you type something else, the suggestion makes way. In the Flexkit Studio app for macOS, Claude Code and Codex now suggest a next message too.

## 0.3.14

### Patch Changes

- d6f522f: Saving a record writes only the fields you edited. Before, every field was written with the value it had when the record was opened, which undid changes made meanwhile by other people, automations or a sync.

## 0.3.13

### Patch Changes

- 54c4ac5: The Sync section of a plugin's page shows the first sync's progress from the start, also for a store with few records, notices within seconds when a sync is started in the chat, and says when the last first sync finished and what it read.

## 0.3.12

### Patch Changes

- 4a95af9: See a two-way sync on the page of its plugin (AI → Plugins): whether it is running, how far the first sync is, how many records are linked and what needs attention. Owners and developers can pause and resume it there, and open a chat to set it up or fix a problem.

## 0.3.11

### Patch Changes

- d52f713: Lists of records no longer cut off the chips of a `list` attribute. They stay on one line: as many as fit the column, then how many more there are, such as `+2`. Hover over them to see the whole list. These columns are also a little wider by default; `options.size` still sets the width.
- 5d1000b: Number attributes can have a unit: set `options.unit` to `'cm'`, `'kg'`, `'%'`, `'hours'` or any other short text. The Studio shows it in the field and in lists of records, such as `159 cm`.

  The value stays a plain number, so sorting, filtering and the API work as before, and existing number attributes can get a unit without changing their data. The unit describes the values; changing it later doesn't convert them.

- 4b83bdb: A number can have a different unit on each record. Point `options.unitAttribute` at a `select` attribute of the same entity that lists the units, such as `lengthUnit` with `cm` and `in`. The Studio shows both as one field, with the unit as a dropdown, and as one column, such as `62.5 in`.

  Both stay ordinary attributes in the API. Sorting and filtering compare the numbers alone, so 62.5 in comes before 100 cm; use one `options.unit` for all records if you need to compare them.

- Updated dependencies [5d1000b]
- Updated dependencies [4b83bdb]
  - @flexkit/schema@0.2.17

## 0.3.10

### Patch Changes

- e276145: New `list` input type: a list of short texts kept in one text attribute, such as tags, materials, features or email addresses. The Studio shows each item as a chip. Press Enter or type the separator to add an item, Backspace to remove the last one, or paste a list or a spreadsheet column. Lists of records show the chips too, unless the attribute sets another `previewType`.

  Items are separated by a comma by default. Set `options.separator` to use another one, for example `'\n'` when items contain commas. The value stays ordinary text (`winter, sale`), so an existing text attribute can switch to `inputType: 'list'` without changing its data.

- c2bdb43: Approvals gain the `sync` kind: the Flexkit Agent asks before it changes a two-way sync connection with a system such as Shopify, for example saving the field mapping and starting the first sync, or pausing and resuming it. The review card marks these with a **Sync** badge, takes its title from the approval's summary and shows what the change does, such as creating or deleting records in the other system, followed by the mapping. Studios older than this release show the summary as the title and the rest under **Action details**.
- Updated dependencies [e276145]
- Updated dependencies [c2bdb43]
  - @flexkit/schema@0.2.16
  - @flexkit/agent-protocol@0.4.3

## 0.3.9

### Patch Changes

- af7dea4: Sign in to Claude Code or Codex from AI > Local agents in the Flexkit Studio app for macOS. Click "Sign in" and finish in your browser; the page updates when you are done. You no longer need to copy a command into a terminal, though it is still there under "Having trouble?".
- af7dea4: AI > Local agents in the Flexkit Studio app for macOS now shows when a newer version of Claude Code or Codex is available, with an "Update" button that runs the program's own update. Nothing updates until you click it.

## 0.3.8

### Patch Changes

- b556b90: Local agents are now available in the Flexkit Studio app for macOS, with nothing to set up first. Open AI > Local agents and turn on Claude Code or Codex, and it appears in the chat's model picker under "This computer". An agent stays off until you turn it on. The hosted Studio and the Windows app do not have local agents.

## 0.3.7

### Patch Changes

- 3fc99fd: `FlexkitDesktopBridge` has a new optional `localAgents` member. It belongs to an experimental desktop feature that is off by default, so nothing changes in the Studio you run today.
- 3fc99fd: In a desktop app that can run local agents, the "Local agents" page has a new switch that lets agents ask to change files and run commands on your computer. It is off by default. When it is on, the chat shows the exact command or the file and its new contents each time, and nothing happens until you approve. Nothing changes in the hosted Studio or in desktop apps without the feature.
- 3fc99fd: In a desktop app that can run local agents, a chat with one can now show an approval request when the agent wants to change records: the change is described, and nothing happens until you approve it. Nothing changes in the hosted Studio or in desktop apps without the feature.
- 3fc99fd: In a desktop app that can run local agents, a message to a local agent can now carry attachments: Claude Code reads images, PDFs and text files, Codex reads images and text files. Create Image works in those chats too: Flexkit's image models make the image, so a cloud model answers that message and your local agent stays picked for the next one.
- 3fc99fd: In a desktop app that can run local agents, the chat's model picker now also lists the agents turned on in "Local agents". A chat started with one runs on that computer and is kept there. Nothing changes in the hosted Studio or in desktop apps without the feature.
- 3fc99fd: When a local agent asks to run a command, the approval card in the desktop app now says what each step of the command does and points out what deserves a second look, such as deleting files, using the network or writing outside the shared folders, above the command itself. Nothing changes in the hosted Studio.
- 3fc99fd: In a desktop app that can run local agents, the "Local agents" page now lets you choose folders on your computer that agents can read during chats in the project. They cannot change the files, and the chat's status line shows what an agent is reading. Nothing changes in the hosted Studio or in desktop apps without the feature.
- 3fc99fd: In a desktop app that can run local agents, the chat's model picker now lists each agent's own models next to its default, with the reasoning effort picked the same way as for a cloud model (for example Codex with one of its models on High). The model and effort can change between messages of a local chat. "Local agents" also gains a "Keep local chats on this computer" switch for desktop apps that save local chats to Flexkit. Nothing changes in the hosted Studio or in desktop apps without the feature.
- 3fc99fd: In a desktop app that can run local agents, the "Local agents" page now says why an agent needs a sign-in of its own when it does, and wraps a long sign-in command instead of letting it run off the page. Nothing changes in the hosted Studio or in desktop apps without the feature.
- 3fc99fd: In a desktop app that can run local agents, a reply that used the web now shows a "Web activity" list of its searches and the pages it opened. Nothing changes in the hosted Studio or in desktop apps without the feature.
- 3fc99fd: Add a "Local agents" settings page to the AI app. It appears only in a desktop app that can run local agents, and lists the coding agents found on the computer with a switch to turn each one on. Nothing changes in the hosted Studio or in desktop apps without the feature.
- 3fc99fd: In a desktop app that can run local agents, chats with a local agent are now in the same history as every other chat, marked with a small laptop. Opening one on the computer that has it continues with the agent; anywhere else it opens as the copy saved to Flexkit. Renaming or deleting it applies on the computer and to the saved copy. A reply written by a local agent says which agent and model wrote it.
- 3fc99fd: The model picker in the chat composer and in the automation form now lists who makes the models (OpenAI, Anthropic and so on) instead of one long list; pointing at one opens its models beside it. Typing in its search box finds a model by name across all of them, and the closed picker is as wide as the model's name. Auto stays at the top.
- 3fc99fd: In a desktop app that can run local agents, a chat can now move between cloud models and local agents. Every chat's model picker offers both; the chat continues where the picked model runs, and the new model is given what was said so far. A local chat can also move from one agent to another. In the hosted Studio, a chat last answered by a local agent continues with your usual model.
- Updated dependencies [3fc99fd]
  - @flexkit/agent-protocol@0.4.2

## 0.3.6

### Patch Changes

- 615de34: Approval cards for record changes now show why the agent proposes the change, for example "Price (default) fell 90% (€63.99 → €6.40), past the 30% threshold.", above the before and after values. `AutomationApprovalPreview` has a new optional `reason`; backends that don't send one show the card as before.
- Updated dependencies [615de34]
  - @flexkit/agent-protocol@0.4.1

## 0.3.5

### Patch Changes

- 2c51b2e: Lists and records open faster when you come back to the Studio after a pause. The Studio now wakes the project's API as soon as you return to the window, so it is ready by the time you open a grid or a record.

## 0.3.4

### Patch Changes

- e07edb5: Plugins that connect with credentials and let you choose an access level, such as Adobe Commerce (Magento), now show the level on each connection and keep it selected when you reconnect.
- 66e43e6: The project selector in the desktop app and the hosted Studio now picks up projects you delete, create or are invited to from the Dashboard. The list refreshes when you return to the window and when you open the selector, so you no longer need to restart the app. A deleted project you still have open shows "Project not found" instead of the starter onboarding.

## 0.3.3

### Patch Changes

- 4c1d127: Plugins that connect to an account at its own address, such as a WooCommerce store, now ask for the address in the connect dialog before you approve Flexkit there. A Reconnect goes back to the same address.
- 1f64616: Template categories show their proper names, such as "Orders & Customers" instead of "Orders Customers".

## 0.3.2

### Patch Changes

- 17adf58: Plugins can now offer a choice of access (such as Read-only or Full access) before you sign in, and plugins whose connections each work in one project, such as Supabase, ask which project to use after you sign in. Connected accounts show their access level, and you can change the project from the account's menu.
- c26dfb3: Removed the "Ready to use" section from the template gallery.

## 0.3.1

### Patch Changes

- c9e9a7d: Six more template avatar icons, so the newest catalog templates (newsletter, stuck orders, accounting, replenishment, moderation policy and review sentiment) show their own icon instead of the generic one.
- 2d083ed: Templates now have colorful avatars: each template shows its own icon on a tile of its own color, in the template gallery, on its page and in the Automations empty state. Every template in the gallery is now labelled Automation or Skill. Templates from an older catalog get a color picked from their name and the usual automation or skill icon.

## 0.3.0

### Minor Changes

- cbf09aa: Skills: every member keeps personal skills, while owners and developers also manage project and space skills. A skill can load **Always**, as part of every chat and run that can see it, for short rules such as tone or format; the list marks such skills. **History** on a Studio skill lists its saved versions, shows each one, and restores an earlier one as a new version. A skill proposal's review card shows its load mode. Older platforms that send no load mode or versions change nothing: skills load when relevant and the history says it is not available.

### Patch Changes

- 93a00e7: Add templates: ready-made automations and skills to start from. A new Templates tab next to Plugins and Skills lists them, showing first the ones whose plugins are already connected. Each template's page explains what it does and what it needs, and shows an example of its output. Use template opens a chat in which the Flexkit Agent sets it up for your project: it finds the matching fields in your schema, connects any missing plugins, asks for a few settings, and creates the automation paused so you can try it first. Automations and skills made from a template show which one they came from. When a project has no automations yet, the Automations page suggests templates. The tab only appears on platforms that support templates.

  `AutomationProposalPreview` has a new optional `enabled` field. When it is `false`, the review card says the automation starts paused.

- Updated dependencies [93a00e7]
- Updated dependencies [cbf09aa]
  - @flexkit/agent-protocol@0.4.0

## 0.2.51

### Patch Changes

- 1e9496d: The automation editor's Slack channel picker marks private channels with a lock. For a personal automation, it disables the channels its creator cannot post to (private channels they are not in, or when their Slack account is not linked), flags ones already chosen, and links to the page where members link their Slack account. A save refused for such a channel shows the same link.

## 0.2.50

### Patch Changes

- 30bc01e: Owners and developers can turn on the Flexkit Agent in Slack from **AI → Plugins → Slack**: a switch per connected workspace lets members ask the agent in channels and direct messages, and **Channel spaces** sets which spaces each channel's answers may draw on. Against a platform without the Slack agent the section does not show.

## 0.2.49

### Patch Changes

- 1d55e7f: A provider sign-in (GitHub, Google) no longer hangs when Flexkit does not answer the final step. After 15 seconds the login counts as failed and the login screen shows again, so you can sign in again. An error response from Flexkit also counts as a failed login. This covers the `/api/flexkit/get-token` route of the Next.js, Astro and TanStack Start adapters, and the desktop app.

## 0.2.48

### Patch Changes

- 6161931: The Flexkit Agent can create images. Ask for one in the chat, or choose **Create image** in the composer's **+** menu to make sure the next message produces one. The image chip in the composer picks the image model (GPT Image, Seedream or Nano Banana; GPT Image by default) and the aspect ratio. Each image shows in the chat with actions to download it, copy it, open it full size, edit it, try it again with another model, or save it to the project's assets.

  `@flexkit/agent-protocol` adds the `generated-image` data part, the `AGENT_IMAGE_MODELS` catalog and `agentImageRequestSchema` for the optional `imageGeneration` field of a chat message. Studios older than this release show a generated image as an unknown part.

  `flexkit chat` prints a link to each image the agent creates.

- 6309c38: Email login now says what went wrong. It shows a message when there have been too many attempts, and a general error for any other failure instead of nothing. When the sign-in is declined on the confirmation page, Studio stops waiting and says so. Reloading the page while waiting for the emailed link keeps waiting instead of showing the form again.
- Updated dependencies [6161931]
  - @flexkit/agent-protocol@0.3.16

## 0.2.47

### Patch Changes

- 47b5c41: Editors and contributors can create their own personal automations, when the project allows it.

  **Studio**
  - Editors and contributors get the New Automation button when the project allows it.
  - Their automation form is personal-only: visibility is fixed to Personal, and webhook triggers, Slack and Teams delivery, custom tools, the project's shared plugin connections, "any automation" and schema deployment job triggers, and Auto-approve are not offered. A short line says why. A job trigger that follows an automation they can no longer see keeps it and says so. Plugin tools use their own connections, and only read-only tools run.
  - When an owner or developer makes an existing project or space automation personal, Studio asks first: only they will see and manage it, its subscribers are removed, and it runs with their own role and spaces. Only the person who created an automation can make it personal; for anyone else the Personal option is disabled and says so.
  - When the server refuses to save, run or delete an automation, Studio shows its explanation instead of "Request failed".
  - An automation the platform switched off says why in the list and on its page: switched off by an owner, the creator's role no longer allows it, the credit limit was reached, or loop protection.
  - Activity shows automation notices (for example, an owner switched off one of your automations) with a neutral "Notice" label and a link to the automation, and the notification settings can mute them.
  - New `canCreatePersonalAutomations` field in the `Capabilities` returned by `useCapabilities` and `resolveCapabilities`.

  With an older backend that does not report the new capability, the Automations screens and the form behave exactly as before.

  **Agent protocol**
  - `ActivityItemKind` gains `automation_notice`.

  **CLI**
  - `flexkit activity` labels automation notices as "automation notice" and suggests `automations inspect <id>` for them.

- 88b7943: When a plugin needs a step on the provider's side before connecting, such as an admin allowing Flexkit, its page and the chat connect card show it in a notice with a link to the provider's guide. The notice is hidden once the plugin is connected, and nothing changes on platforms that don't send notices.
- 47b5c41: - The project selector no longer offers "New project". Create new projects from the Dashboard; an account's first project can still be created in Studio.
  - The account menu under your avatar cuts a long name or email address to the menu width with an ellipsis; hover it to see it in full.
  - Select fields have the same muted background as text inputs in dark mode, so every select in Studio matches the fields around it. This includes the exported `SelectTrigger` in custom apps; pass your own background class (for example `fk:dark:bg-transparent`) to keep one transparent.
  - The project selector no longer lists projects you can't open. A self-hosted Studio lists every project in its configuration, and the ones you aren't a member of used to appear by their id and open to "No access to this project".
- Updated dependencies [47b5c41]
  - @flexkit/agent-protocol@0.3.15

## 0.2.46

### Patch Changes

- df5b623: - Desk no longer fails with "must have a selection of subfields" on image and file fields whose schema says `inputType: 'image'` or `'file'` (as schemas written by the agent did); every asset field now uses the asset widget.
  - The "Schema mismatch" banner has a Reload button and, for owners and developers, "Ask the agent to fix it", which opens a new chat with the error typed in, ready to send.
  - Fixed a page crash (minified React error #185) when one list on the page hit a schema mismatch while another loaded fine.
  - A page that crashes now explains what happened and offers "Try again" and "Reload"; the technical message is folded under "Technical details".
  - An owner's empty project that did not start in Studio (created in Dashboard or the CLI) now offers the commerce starter in its empty chat.

## 0.2.45

### Patch Changes

- 2f47a3f: Project roles now form a ladder for content, and the Studio and CLI follow it: Viewers read; Contributors create and edit records, link related records and upload assets; Editors also delete records and manage Knowledge documents; Developers and Owners also set up the project.

  **Studio**
  - Delete actions (rows and bulk delete in Desk, assets and tags in the asset manager) are shown only to members who may delete, so Contributors no longer see a Delete button the server refuses.
  - Adding, renaming, moving, re-indexing, removing and linking Knowledge documents is offered to Editors, Developers and Owners. Contributors and Viewers keep the read view.
  - When the server refuses an action because of your role or spaces, you now see its explanation as an error message (for example "Your role (Contributor) cannot delete records. Ask a project owner for the Editor role.") instead of a red "Schema mismatch" banner that also hid the table. A delete that fails now always closes cleanly and says so.
  - Your avatar in the top bar shows your initial when you have no picture: the first letter of your name, or of your email address if you gave no name.
  - New exports for custom apps: `useCanDeleteRecords`, `useCanManageKnowledge`, `useCapabilities`, `resolveCapabilities` and the `Capabilities` type. `useCanMutate` and `canMutateData` are unchanged.

  The Studio reads what a role may do from the backend. With an older or self-hosted backend that does not report it yet, the Studio offers every member the same actions as before. Two small changes apply everywhere: Viewers no longer see the bulk Delete in Desk and the asset Delete as disabled buttons, they are hidden; and a delete that fails closes its dialog and says so.

  **CLI**
  - `flexkit members` and `flexkit tokens create` list the roles in ladder order (viewer, contributor, editor, developer, owner) and their help says what each role may do. `flexkit members ls` lists editors above contributors, in the table and with `--json`.
  - The help of `flexkit project pause` and `flexkit project unpause` says that owners and developers can pause and unpause a project.

  No commands, flags or output shapes changed.

- 011a603: When the Studio was deployed again while it was open, opening an app whose code belonged to the previous deployment showed a red "Failed to load chunk …" error. It now says that a new version is available and offers a Reload button. The page is not reloaded on its own, so when only one app fails, unsaved work in the other open apps is kept until you choose to reload.
- 1c6efd8: A link or an image on another site can no longer sign a visitor out of a self-hosted Studio: `/api/flexkit/logout` now refuses requests the browser marks as coming from another site. Calls from your own application and visits from the address bar work as before.

  The email sign-in screen tells you when the link has expired and offers to try again. It used to stop checking after five minutes without saying anything; it now waits for as long as the link works (one hour).

  The Next.js adapter sends the headers of a JSON answer, which it used to drop.

## 0.2.44

### Patch Changes

- 743cef6: The Studio's sign-in endpoints (`/api/flexkit/get-token` and `/api/flexkit/set-token`) now only accept a sign-in that the same browser started, and only return to a page of the Studio itself:
  - A provider sign-in (Google, GitHub) carries a one-time value that the callback checks against a cookie of the same browser. A link to the callback with someone else's code no longer signs you in to their account.
  - The email sign-in endpoint refuses requests from other sites and values that are not a session id.
  - The `redirect` parameter can no longer send the browser to another site.

  Self-hosted Studios get this by updating the package. Tabs that were open on the login screen before the update need one reload. If your Studio runs over plain HTTP behind a reverse proxy, the proxy must pass the public host on (`Host` or `X-Forwarded-Host`), or email sign-in is refused; over HTTPS nothing needs configuring.

## 0.2.43

### Patch Changes

- c863e5c: After you ask for a sign-in link, the Studio login screen now looks like the dashboard's: an "Email Verification" heading, the instructions as plain text instead of a light box, and the confirmation code large and centered below them.

## 0.2.42

### Patch Changes

- b31cb3d: Email sign-in now shows a six-digit confirmation code in Studio and in `flexkit login`. The page that the emailed link opens asks you to approve the sign-in and shows the same code, so you can tell your own request from one somebody else started with your address.

## 0.2.41

### Patch Changes

- e20486e: People who cannot manage automations no longer see an empty box where a webhook trigger's URL would be: Studio and `flexkit automations inspect` say that project owners and developers can see it. The help text of `flexkit webhooks --secret` now says that the secret signs each delivery.

## 0.2.40

### Patch Changes

- 7ae4e17: Explain hibernated projects. A Free project hibernates after a week without activity: its data is kept and an owner wakes it up from the dashboard. Studio shows a "Project Hibernated" notice with a link to wake it up (from the new `PROJECT_HIBERNATED` API error code), and `flexkit project pause|unpause` says the project is hibernated and points to the dashboard instead of trying to pause or unpause it.
- 599c7a7: Studio no longer tells people to run `flexkit deploy` when a project or its schema cannot be loaded. Opening a project that is not in your list (deleted, a wrong link, or not shared with you) shows **Project not found** with what to do next, and a self-hosted Studio points to the project ID and the Flexkit API handler. A request that no longer matches a changed schema asks you to reload the page.

## 0.2.39

### Patch Changes

- 5358431: Update the README and package description to describe what Flexkit offers today.

## 0.2.38

### Patch Changes

- bc13db5: Add the `run-search` and `read-run` data parts for agents that search and read past automation runs. Studio shows the runs found in a "Past runs" card linked to each run, with status lines while the agent searches or reads.
- Updated dependencies [bc13db5]
  - @flexkit/agent-protocol@0.3.14

## 0.2.37

### Patch Changes

- e81a8fb: The Flexkit Agent can search and read your own past chats. Add the `chat-search` and `read-chat` data parts, and show the past chats the agent found as a card in the chat, each linking to its chat.
- Updated dependencies [e81a8fb]
  - @flexkit/agent-protocol@0.3.13

## 0.2.36

### Patch Changes

- 3d42ee9: Suggested prompts in an empty chat (the sample-store questions and the "design a schema" prompts) can now be dismissed: a suggestion disappears once it has been sent, and "Hide suggestions" removes the rest. The choice is saved for the signed-in user in each project, so it carries across browsers and the desktop app.
- a4cd6e2: The commerce starter's progress message now says it usually takes under a minute, matching how fast the starter runs.

## 0.2.35

### Patch Changes

- 58e2c20: Desk, record forms and the Graph app now work with a default scope of any name: they find it through `isDefault` instead of expecting a scope called `default`. Projects whose default scope is named after a market (for example `eu`) no longer show "Cannot query field default", and new records are saved in that scope.
- 58e2c20: When the first message of a "Describe your business" project cannot be sent, the description goes back into the chat composer instead of being lost.
- 58e2c20: The new project's chat no longer stays on "Getting your store ready…" after the commerce starter finished: it keeps checking the starter's progress for as long as the chat is open.

## 0.2.34

### Patch Changes

- 69f1ed9: Creating a project in the hosted and desktop Studio now asks how to start: the commerce starter (22 entities for catalog, inventory, orders, customers and marketing, with EU, UK and US markets, plus an optional Aven Living sample store), a description of the business that the AI agent turns into a schema, or an empty project. The new project's chat shows the starter's progress and then questions the sample store can answer. Email sign-ups are asked for their name first, and the email sign-in message reads naturally in the desktop app.

## 0.2.33

### Patch Changes

- 5a54b6b: New users can start in the hosted and desktop Studio: an account with no project now creates its first one from a welcome screen and lands in the AI chat, and the project switcher has a "New project" entry. Email sign-in creates an account for a new address, and the login screen reads "Welcome to Flexkit".

## 0.2.32

### Patch Changes

- 41fc764: Preview on a chat or automation artifact opens it in the browser from the desktop app; it did nothing there.
- 2d4fcce: Transcript on an automation run downloads the transcript in the desktop app; the button did nothing there.

## 0.2.31

### Patch Changes

- d79da6a: Studio now picks up schema changes deployed outside the current tab (the agent, the CLI). The listing's reload button refetches the project schema before reloading the rows, and the schema is refetched when you return to the tab, at most every 15 seconds. A failed refetch keeps the schema that already loaded.

## 0.2.30

### Patch Changes

- b7ee6ca: The edit drawer now always loads the record from the server, so it shows changes made outside Studio (through MCP, the API or another user) instead of a stale cached copy.

## 0.2.29

### Patch Changes

- bd1ec8d: Messages about connecting plugins point to AI → Plugins, the section's actual name, instead of AI → Marketplace.

## 0.2.28

### Patch Changes

- 092471f: The chat agent can write skills: it proposes a new skill or a change to one, and the review card lets you edit the name, description and Markdown content, shows a line-by-line diff of what a change does, and saves the skill only when you approve.
- Updated dependencies [092471f]
  - @flexkit/agent-protocol@0.3.12

## 0.2.27

### Patch Changes

- d1c29bc: Plugins can connect with credentials of an app you create at the provider, starting with Shopify: the connect dialog takes the store domain and the app's Client ID and secret (or a legacy Admin API token), and a secret pasted into the chat is removed like a plugin token.

## 0.2.26

### Patch Changes

- f3bacc3: The login screen no longer crashes when the sign-in options fail to load; it says so and offers to try again.

## 0.2.25

### Patch Changes

- a9aceec: Plugin logos look the same everywhere: the chat connect card shows them edge to edge like the Marketplace instead of inset on a gray tile, logos are never stretched, and a missing or broken logo shows a plain tile instead of a broken image.

## 0.2.24

### Patch Changes

- c127cb7: Plugins that connect with an API token instead of a sign-in, such as Tinybird, open a form in the Marketplace and in the chat's connect card where you paste the token. Flexkit checks it with the provider before saving it, stores it encrypted and never shows it to the agent; Studio shows only its last four characters. Reconnect replaces the token in place. A chat message that contains a token in the format of a Marketplace plugin is not sent: Studio removes the token from the message and points you to the connect form instead.

## 0.2.23

### Patch Changes

- e220947: The hosted Studio and the desktop app tell Flexkit when the Graph app is opened in a project and when the desktop app is launched (with its version and OS), once per session, so Flexkit can see which features are used. These events follow the error reporting setting: off in local development and for Studios that list their own projects, and `flexkit:telemetry` in local storage (or the older `flexkit:error-reporting`) turns both on or off.

## 0.2.22

### Patch Changes

- 0d63b94: The hosted Studio and the desktop app report unexpected errors (uncaught errors, unhandled promise rejections and errors shown by the Studio's error screens) to Flexkit, so they can be found and fixed. A report holds the error (with email addresses masked), the Studio page path without its query string, the current project and the Studio version. Reporting is off in local development and for Studios that list their own projects; set `flexkit:error-reporting` to `on` or `off` in the browser's local storage to force it either way.

## 0.2.21

### Patch Changes

- d06715f: Graph app: a Query view. Write any GraphQL query in an editor with completion against the project schema and draw its result on the canvas: every object with an id under an entity field becomes a node, every nested relationship selection a line. The same result is shown as a table and as JSON, examples per entity get you started, and a run can add to the canvas instead of replacing it.

## 0.2.20

### Patch Changes

- 7206da3: Graph app: the inspector's entity badge is filled with the entity colour, its Open record, Expand and Hide buttons fit on one row, and the sidebar's entity list is titled "Nodes". Desktop app: the close button in a drawer's header, and anything else in a drawer or dialog that overlaps the navbar, receives clicks instead of starting a window drag.

## 0.2.19

### Patch Changes

- 8d99f93: Chat file chips know from the first render whether the file is already in Knowledge, in every session, and link to the document. The Studio hashes each upload so the platform can match it against the documents the reader may see.
- 9c85631: Knowledge documents can apply to a whole entity type: an "Applies to" picker on the document page, a Knowledge button on each Desk list, and the record panel shows the documents a record inherits from its type.
- 3aee51a: New Graph app in the Studio: explore records as nodes and relationships on a WebGL canvas. Search a record or start from an entity, expand a node's relationships page by page, hide nodes, pin positions, switch entities on and off in the legend, and open a record from the inspector. Desk lists get an "Open in Graph" button for the selected records and the record drawer a "View in Graph" button.
- 698c47d: Graph app: dragging a node pulls its neighbours along so a cluster can be pulled apart, graphs above 300 nodes label only the pointer's surroundings and the selection until zoomed in, and the entity palette grows to 12 hues validated for colour-blindness on both themes.
- cd55d49: Chat and run replays render the agent's knowledge searches as a card with the cited documents and passages, linking into the Knowledge app, and show which document it is reading. Files attached to a chat get an "Add to Knowledge" button.
- e23eff0: The Knowledge document list uses the full width and offers a list layout (the default, with Untitled UI file icons and status, type, size and date columns) and a grid layout with a preview of each document's opening text; rows, cards and the document page share a three-dots menu with download and remove.
- 1a66cb9: Documents can be attached to records. A record in the Desk shows its attached documents in a Knowledge section with an "Attach document" picker, and a document page lists the records it is linked to, with the record labels resolved from the data. When a question is about a record, the agent searches its attached documents before the rest of Knowledge.
- 1a66cb9: Record drawers now nest: opening a drawer from inside another keeps the one behind mounted and slides it aside, so a good part of it stays readable, and the gap adapts so no drawer leaves the viewport however many are stacked. The drawer primitive moved from Vaul to Base UI.
- 1a66cb9: The multiple-relationship field keys its preview badges by record id instead of label, so two related records with the same name no longer trigger React's duplicate-key warning when a record drawer opens.
- Updated dependencies [8d99f93]
  - @flexkit/agent-protocol@0.3.11

## 0.2.18

### Patch Changes

- e794dcb: Add the Knowledge app: upload documents or add public web pages, follow their indexing, control which spaces and the agent can read them, browse their passages, re-index or remove them.

## 0.2.17

### Patch Changes

- f90e59e: Desktop app: search results can be clicked and hovered again. Chromium 152 (Electron 44) made `app-region` inherited, so the dropdown rows inside the draggable navbar started a window drag instead of receiving the click; the search widget and inline popovers now opt out of the drag region.
- Updated dependencies [e786744]
  - @flexkit/agent-protocol@0.3.10

## 0.2.16

### Patch Changes

- 70919a6: Faster Studio search: requests are debounced, need at least two characters, ask for fewer hits per entity when searching all entities, and keep the previous results visible while the next request is in flight.

## 0.2.15

### Patch Changes

- 1049445: The app bar's version entry shows the Studio's package version on the web instead of a fixed 1.0.0.
  - @flexkit/schema@0.2.15

## 0.2.14

### Patch Changes

- 170a8fa: Plugin connections from the desktop app trust the Flexkit backend the app was built for; the page hostname inside the app says nothing about it.
- 170a8fa: Connecting a plugin no longer fails with "Connection window was closed" while the provider's sign-in page is open: providers isolate their pages, which made the popup look closed to the Studio. The wait now ends with the connection's status (or the timeout) once the popup has left for the provider.
  - @flexkit/schema@0.2.14

## 0.2.13

### Patch Changes

- 98ff5a8: Desktop app support: a new `@flexkit/studio/electron` adapter runs the Studio BFF inside an Electron main process (session from the app's store instead of a cookie, `flexkit://auth/callback` login), and the Studio reads an optional `window.flexkitDesktop` bridge for the dock badge, native notification focus, deep-link navigation and update prompts. The web Studio is unchanged.
- 98ff5a8: The Explorer's welcome comment no longer calls it an in-browser tool, since it also runs in the desktop app.
- 98ff5a8: Lists in an app behind the active one no longer page through the whole entity while hidden: the asset grid and the data table wait until their app is in front again before loading more.
  - @flexkit/schema@0.2.13

## 0.2.12

### Patch Changes

- 9824276: Connect card: a sign-in in progress or a failed one now survives the card being redrawn when the agent's reply finishes, and a failure names its reason instead of only "didn't finish".
  - @flexkit/schema@0.2.12

## 0.2.11

### Patch Changes

- 8df13d7: Connect plugins from the chat: the agent's connect card shows the plugin with Authorize (or Reconnect), a consent dialog with the same scope choices as the Marketplace, a "didn't finish" state with Retry, and the connected account. A finished connection continues the chat in a new turn, shown as a short "Connected …" notice.
- Updated dependencies [8df13d7]
  - @flexkit/agent-protocol@0.3.9
  - @flexkit/schema@0.2.11

## 0.2.10

### Patch Changes

- 297e77f: Show the agent's CSV and JSON exports: an "Exporting records" status line with the running row count, and an "Exported file" card with a download.
- Updated dependencies [297e77f]
  - @flexkit/agent-protocol@0.3.8
  - @flexkit/schema@0.2.10

## 0.2.9

### Patch Changes

- acfe7ea: Show the chat agent's Ask User Question cards: pick options, type your own answer, skip, or reply in the composer to answer. Questions also appear in Activity.
- Updated dependencies [acfe7ea]
  - @flexkit/agent-protocol@0.3.7
  - @flexkit/schema@0.2.9

## 0.2.8

### Patch Changes

- 1554896: Automations can be triggered when a job finishes (a schema deployment, another automation's run or a bulk action) and by a poll condition (a read-only GraphQL query checked every few minutes).
- Updated dependencies [1554896]
  - @flexkit/agent-protocol@0.3.6
  - @flexkit/schema@0.2.8

## 0.2.7

### Patch Changes

- 0237b03: Show the Activity unread dot in the success color.
- 10afed4: Show proposed automation changes as a before/after card, name the monitor an automation proposal replaces, and add "Turn into automation" to entity, poll and webhook monitors.
- Updated dependencies [10afed4]
  - @flexkit/agent-protocol@0.3.5
  - @flexkit/schema@0.2.7

## 0.2.6

### Patch Changes

- 42733f6: Show chat monitors: when the agent watches a long job (a schema deployment or a background sandbox command), a "Watching" chip with a Stop button sits above the composer, the chat keeps refreshing so a turn the monitor starts appears on its own, and the monitor's events show as a compact card in the conversation. Monitor wake-ups also appear in Activity, with their own switch in the notification settings.
- Updated dependencies [42733f6]
  - @flexkit/agent-protocol@0.3.4
  - @flexkit/schema@0.2.6

## 0.2.5

### Patch Changes

- d28fecf: Activity notifications reach you in the hosted Studio even with no Studio tab open, through Web Push, once you allow notifications. A new notification settings menu in Activity turns desktop notifications on or off for approval requests, automation failures and automation results, and the approval reminder email on or off; the settings apply to every project. Studio embedded in your own app keeps in-tab notifications and also follows these settings.
  - @flexkit/schema@0.2.5

## 0.2.4

### Patch Changes

- 6d17b6c: Approve automations the Flexkit Agent proposes from a chat: the review card shows when the automation runs, who sees it, its notifications, plugins and model, and lets you edit its instructions before choosing Create or Create and run once now. Automations gain a Notifications setting (results that need attention, every run, failures only or never), a Notify the creator switch and a Subscribers list; their results and failures appear in Activity.
- 4f3840b: The plugin list now shows a red warning triangle, with a tooltip, for a plugin whose account needs to be reconnected, instead of the green check.
- Updated dependencies [6d17b6c]
  - @flexkit/agent-protocol@0.3.3
  - @flexkit/schema@0.2.4

## 0.2.3

### Patch Changes

- 615fdac: Add an Activity section to the AI app. It lists approval requests waiting on you and opens each one on its own page, where you can approve or reject it. A bell next to your avatar shows how many requests are waiting, from every app. While Studio is in the background, new items show as desktop notifications once you turn them on from Activity.
- Updated dependencies [615fdac]
  - @flexkit/agent-protocol@0.3.2
  - @flexkit/schema@0.2.3

## 0.2.2

### Patch Changes

- 75b52d9: The agent chat composer stays open while a turn runs. A message sent meanwhile is shown at once and either steers the running turn or starts the next one when it ends; the stop button becomes the send button as soon as there is a draft. A message the agent received mid-turn is shown inside the reply at the point it arrived.
- 75b52d9: Start a new agent chat and send its first message in one request instead of two.
- f68d6ed: Studio quality of life: the AI app is now the first tab and the default app of a project. Opened apps stay mounted while another app is in front, so switching from a chat to Desk, the Asset Manager or the Explorer and back finds the chat (and the other apps) exactly as they were left, with the app bar button returning to the page each app was last on. The agent composer also remembers unsent text per chat, including the New chat page, across chat switches and reloads.
- 4afd645: The agent composer's prompt input now follows the shadcn/ui Input Group and Attachment pattern: a round outlined attach button, a round primary send button with an up arrow, a padded textarea, and a header that lists drafted attachments as removable chips when nothing custom is rendered in it. The `Attachment` primitives are exported from `@flexkit/studio/ui`, and the shadcn config now targets the `new-york-v4` registry style. Every prompt input export keeps its name and props.

  A new chat now greets with the composer in the middle of the page, ChatGPT-style, with the intro paragraph removed and the placeholder reading "Ask Flexkit anything about <project>...". The composer moves to the bottom as soon as the first message is sent, and its corners are rounder.

- Updated dependencies [75b52d9]
  - @flexkit/agent-protocol@0.3.1
  - @flexkit/schema@0.2.2

## 0.2.1

### Patch Changes

- 6d2d7a3: Resume agent streams across reconnects without replaying accepted output, preserve approval and structured-output state, and reduce chat polling with lightweight status requests and paginated history.
  - @flexkit/schema@0.2.1

## 0.2.0

### Minor Changes

- bcfdbad: Schema change approvals. The Flexkit Agent can now propose schema changes on app-managed projects; approvals of `kind: 'schema'` carry a `preview.schema` summary and render a dedicated card listing the entities and attributes added, changed or removed, with breaking changes called out. After an approved schema deployment completes, the Studio refetches the project schema so the new entities appear without a reload.

### Patch Changes

- Updated dependencies [bcfdbad]
  - @flexkit/agent-protocol@0.3.0
  - @flexkit/schema@0.2.0

## 0.1.1

### Patch Changes

- 8cce4ae: The BFF (`/api/flexkit/*`) now answers 401 to an `Authorization: Bearer flk-…` API token instead of forwarding it as the Studio session. API tokens belong on direct calls to the project API; the BFF only carries a user's session.
  - @flexkit/schema@0.1.1

## 0.1.0

### Minor Changes

- 8e85705: The Studio renders the schema deployed to each project instead of a bundled config. Breaking:
  - Mount with `<FlexkitStudio projectIds={['abc']} basename="/studio" />`; the `config` prop is gone and `basePath` moved to the `basename` prop. The Studio fetches each project's schema from `GET /<projectId>/api/schema` after login.
  - Desk, Asset Manager, Explorer and AI are built in. `@flexkit/desk`, `@flexkit/explorer`, `@flexkit/asset-manager` and `@flexkit/ai` are folded into `@flexkit/studio` (their public types are re-exported from it) and the `extensions`, `contributes`, `defineExtension`, navbar, `formFields` and `previewFields` extension points are removed.
  - Icons are lucide names (`menu.icon: 'Tag'`, `groups[].icon`), rendered on demand so the icon set no longer ships in the main bundle. `hidden` / `readOnly` are booleans. Form validation runs from the deployed JSON Schema with messages generated from the attribute label.
  - `defineConfig` and `defineEntity` are re-exported from `@flexkit/schema`.

- 7e9cd0b: Hosted mode. `projectIds` is now optional on `<FlexkitStudio />`: without it the Studio signs the user in once (no project to pick on the login screen), lists every project the account can access across its teams, opens the one used last on this browser, and switches projects from the navbar, grouped by team. Schemas are fetched per visited project. `useConfig()` exposes `mode` and `projectSummaries`. The framework adapters proxy the reserved `/api/flexkit/-/…` segment to the user-level Flexkit API with the session as a bearer token. Passing `projectIds` keeps today's behaviour.
- af083bf: **Breaking:** custom tools and code skills no longer live in the Studio package. `@flexkit/studio/tools` is removed; import `defineTool`, `defineSkill` and `defineTools` from `@flexkit/tools` and serve them with `createToolsHandler` on their own route. `createFlexkitApiHandler`, `createFlexkitAstroHandler`, `createFlexkitTanStackHandler` and `createFlexkitFetchHandler` take no options any more and only handle Studio auth and the API proxy. The Studio no longer polls a local tools runtime from the page: run `flexkit dev` instead, which works with a self-hosted, hosted or desktop Studio alike.

### Patch Changes

- ec7d261: New built-in `previewType: 'rating'`: numeric attributes render as filled stars in lists, with `options.max` as the star count (default 5).
- Updated dependencies [8e85705]
- Updated dependencies [ec7d261]
  - @flexkit/schema@0.1.0

## 0.0.36

### Patch Changes

- c01435a: Add plugins to an automation from a searchable "+ Plugin tools" menu instead of listing every plugin. Each added plugin is one compact row with its account, tools, status, and a remove button. Plugins and Slack or Microsoft Teams delivery can be connected in place through the sign-in popup, so unsaved automation changes are kept. Delivery rows now sit under Memories, show "Not connected" inline, and report a loading failure instead of spinning indefinitely.

  Export the `Popover` components from `@flexkit/studio/ui`.

## 0.0.35

### Patch Changes

- a24e18f: Return 204 responses from the Flexkit API handler without a body. The local tools dev-connect tick and proxied 204 responses previously attached a JSON body, which made the framework Response constructor throw and logged a 500 in the dev server console on every overlapping tick.
- d0be938: Use Jev to assess Chat GraphQL mutations and plugin actions, automatically approving clear, low-risk requests and asking the user only when review is needed. Charge Jev evaluations to the team and show them in project Usage. Keep Chat responses aligned with the actual approval decision.

  Make approval requests easier to understand: show the action and connected account in plain language, keep technical details collapsed, and let users reject without entering a reason. Automation approval flows retain their existing behavior. Left-align shared dialog titles and descriptions.

- 05bec33: Reduce entity grid work by reusing rich-text serializers, memoizing query generation,
  omitting hidden assets and unused counts, and avoiding speculative pagination on
  initial table load. Asset-manager tag menus share a display-only query without
  asset relationship previews or counts.
- 602aa27: Add the Plugins Marketplace with catalog and detail pages, OAuth connection management, automatic access to all connected, permitted plugin tools in chat, and explicit tool selection for automations. Trusted chat read tools run without confirmation; other plugin calls follow the approval policy. Support plugin tool approvals and read-only plugin skills that can be copied into editable Studio skills. Requires the matching platform plugins API and database migrations.

  Export the shared Alert components from `@flexkit/studio/ui` for marketplace status and permission messages.

- 2581ddd: Virtualize columns in entity grids so offscreen previews and thumbnails mount only
  as they approach the viewport. Preserve column widths, sorting, selection, and
  vertical pagination, and reset horizontal scrolling when changing entities.

## 0.0.34

### Patch Changes

- bb111a6: Add file attachments to the agent chat prompt.
  - `@flexkit/ai`: the chat composer gets a "+" menu with "Add photos or files". Images (PNG, JPEG, GIF, WebP), PDFs and text-like files (TXT, MD, CSV, TSV, JSON, NDJSON, XML, YAML, HTML, CSS, JS/TS, Python, SQL, GraphQL, logs) up to 20 MB are uploaded straight to the platform file store and sent to the agent with the message. Images render as thumbnails with a fullscreen preview, other files as chips showing name and type. New `uploadAgentChatAttachment` API method, `attachments` on `sendAgentChatMessage`, and `AgentChatAttachment` type.
  - `@flexkit/studio`: `PromptInput` `accept` now honours `.ext` patterns like the native attribute; `PromptInputActionAddAttachments` closes the menu on select; `PromptInputActionMenuContent` no longer refocuses the trigger on close, so its tooltip does not pop up after picking an action.

- 5774b96: Rename the Studio composition API to extensions and update all official extension factories, examples, and package documentation.

  This is a breaking API change: use `extensions` for project and nested configuration, replace the former composition type with `StudioExtension`, and supply a machine-readable `id` and required `contributes` object. The optional `name` is a display label. Export `StudioContributions` and the new `defineExtension` helper without compatibility aliases.

  Add the `@flexkit/ai` README with installation, configuration, and an overview of AI workflows, custom tools, and skills.

## 0.0.33

### Patch Changes

- 9bbe14b: Allow dragging files onto the Asset Manager list or grid to upload them through the same path as the Upload button.
- 9bbe14b: Show a loading state on the Asset Manager upload button while files are uploading and the asset list refreshes.
- 9bbe14b: Use the `_asset.url` field in Asset Manager instead of composing a hardcoded images origin with `path`, which produced incorrect URLs for non-image assets.
- 118ce38: Show the total record count when expanding a multiple relationship form field, matching entity listing tables.
- b6d930b: Patch security dependencies across the workspace.
  - Pin `svgo` to 4.1.0 (GHSA-2p49-hgcm-8545, GHSA-w27v-7q3p-w38r)
  - Pin `brace-expansion` to 1.1.18 and 5.0.9 (GHSA-mh99-v99m-4gvg, GHSA-rgw5-rvv9-x895)
  - Pin `seroval` to >=1.5.6 (GHSA-mv8w-475r-vwqw)
  - Upgrade Next.js to 16.3.5 (GHSA-p293-qw3h-jr36, GHSA-2xp9-vwfh-vxw4)
  - Upgrade Astro to 7.3.2
  - Upgrade Vitest to 3.2.6 (GHSA-5xrq-8626-4rwp)

## 0.0.32

### Patch Changes

- e598bc6: Move isPrimary from attributes to an optional entity-level display field that names the attribute shown in relationship previews.
- d1ebaf9: Smooth virtualized DataTable scrolling with spacer rows, higher overscan, and cheaper recycled cells.
- 36bf20f: Rename attribute flags to `hidden`, `readOnly`, `unique`, and `searchable`, and support conditional `hidden` / `readOnly` callbacks in Studio forms.
- 59ccc03: Add `@flexkit/studio/tools` so customer apps can register HMAC-signed custom tools. Production invoke uses the shared signing secret. After a rotate, Flexkit sends `Flexkit-Signature` (current) and `Flexkit-Signature-Previous` (previous) so either `FLEXKIT_TOOLS_SECRET` or optional `FLEXKIT_TOOLS_SECRET_PREVIOUS` still verifies. Localhost Studio (owner/developer) can run custom tools from Agent Chat and Run now; production Studio, schedules, webhooks, and entity triggers always call the production URL.
- 53b79be: Keep the active DataTable sort (and where) on infinite-scroll pages after the first request.
- 8223254: Add entity field groups so long forms can be organized into tabs, including an All fields tab that can be hidden.
- 8976298: GraphQL queries performance improvements
- 53b79be: Speed up DataTable listings with count-store totals, index-backed nullable-column sorting, and less frequent local tools polling.
- 0b115f8: Chat dictation, rolling thinking states"
- 5659fa3: Version-controlled skills. Skills can now be added via code
- 1877cec: Add an entity selector to global search so queries can be limited to one collection, hide the empty state while results are loading, and reset the filter when the project or schema changes.
- 261f06a: Keep entity lists loading while older GraphQL schemas fall back from count-store totals to aggregate counts.

## 0.0.31

### Patch Changes

- 85ef07c: Minor style adjustments and fixes

## 0.0.30

### Patch Changes

- 306e794: Agent chat

## 0.0.29

### Patch Changes

- 1c89ae9: GraphQL query performance: asset connections are now bounded (`first: 3` in list grids, `first: 25` in forms, server-sorted by `sortOrder`) instead of expanding every connected asset per row, nested relationship selections are capped at the 3 items grids actually preview, base64 `lqip` placeholders are no longer fetched for related-entity assets, the relationship picker uses the lightweight `list` selection, pagination pages skip the top-level aggregate count, and Asset Manager tag mutations refetch with the `list` selection. List grids keep accurate "+N" asset badges via the connection aggregate count. Entity edit forms with more than 25 linked assets can load additional pages in the asset-multiple field without treating paged-in edges as new connects.
- 68e0fec: Spaces authorization layer: declare spaces in flexkit.config.tsx and bind them to entities and attributes to scope visibility and editability. The CLI includes space definitions in the deploy payload, the Studio exposes the user's space memberships and filters space-bound entities/attributes from the Desk sidebar, grids and forms, and Automations gain a visibility picker (Project / Space / Personal) with space badges in the list.
- ca6fb4b: New approvals section for approving mutations (HITL)

## 0.0.28

### Patch Changes

- da1860f: Upgrade Studio to Zod 4 and align form validation / demo schemas with Zod 4 APIs.
  Copyable data grid fields
  Zoomable images in Asset Manager
  Grid view in Asset Manager
  Infinite-scroll rows now keep the same height as existing ones with no brief jump
  Improved performance when adding/removing tags to assets
  Improved performance when mass deleting records

## 0.0.27

### Patch Changes

- d68ec49: Add a CLI asset import/export pipeline and migrate uploads to the one-shot assets endpoint.
  - CLI: new `flexkit assets upload` (files, directories, URLs, `--id-from`, `--tag`, `--json`), `flexkit import` (NDJSON/directory/tarball with `_asset` and `_ref` references, `--dry-run`, `--skip-existing`/`--replace`) and `flexkit export` / `flexkit assets export` (round-trippable tarballs with `data.ndjson`, `assets.ndjson` and files).
  - Studio: uploads now go through the single `POST /assets` endpoint which stores the blob and creates the asset node (deduplicated by content hash) in one request; entity saves connect assets by `_id` instead of nested create/update.
  - Asset Manager: per-row actions with Copy ID and Copy URL.

- ed0a3bd: Add per-column ascending and descending sort menus on entity data tables, with a clearable Sorted by toolbar control.
- c64d273: - Improved infinite scrolling functionality in data grids
  - New total records count in data grids
  - New asc/desc sorting option in data grid columns of type global
  - Improved performance when loading data
  - New sortable Updated At column in all entity data grids
  - New reload button in data grids
- 02d8b47: Keep DataTable headers sticky on vertical scroll, and show skeletons while asset search is loading.
- 438a6c8: Tie attribute default values to their data types and preserve numeric and boolean defaults in new entity forms.

## 0.0.26

### Patch Changes

- 6738fbf: Enforce list relationships due to deprecation of single element relationships
- ad393a8: Generate GraphQL operations compatible with Neo4j GraphQL Library v7: pagination and sorting moved from the `options` argument to top-level `limit`/`offset`/`sort` arguments, counts read from `xConnection { aggregate { count { nodes } } }` instead of the removed `*Aggregate` fields, filters use the dedicated input syntax (`{ eq }`, `{ in }`, `{ some }`, `{ none }`), update mutations wrap values in the explicit `{ set: ... }` operator, and reordering an ordered asset gallery updates the existing relationship edge instead of reconnecting it (which would duplicate the relationship in v7).
- 9de8878: Make asset scope optional in schema authoring and fix defineEntity export types

## 0.0.25

## 0.0.24

### Patch Changes

- 797d389: Fix API base URL

## 0.0.23

### Patch Changes

- 0fc1627: Fix API base URL

## 0.0.22

### Patch Changes

- 6f104b5: Automations extension

## 0.0.21

### Patch Changes

- 9563bc9: Improve generated GraphQL operation safety and naming.

  Names generated queries/mutations, includes \_id in create responses for cacheability, and consistently escapes dynamic string literals in generated mutation inputs.

## 0.0.20

### Patch Changes

- cc75129: Upgrade to React 19

## 0.0.19

### Patch Changes

- 26cf0e3: Fix asset selector for single-relationship assets field
- 28516ff: Adds support for ordered multi-asset relationship fields backed by `_asset` relationships. Studio now includes an asset-specific picker, multi-file upload, thumbnail previews, manual ordering via relationship edge `sortOrder`, optimized save mutations, and clearer GraphQL schema mismatch errors.

## 0.0.18

### Patch Changes

- 943fb28: Allow the Studio to load on any pathname

## 0.0.17

### Patch Changes

- 7da8d4c: Fix error when optional 'options' field in schema is missing

## 0.0.16

### Patch Changes

- c727184: Fix React 18/19 type error mismatch
- eb01a1a: Fix type error in Resizable component
- 92faeda: Solves the following console error: "Encountered a script tag while rendering React component. Scripts inside React components are never executed when rendering on the client."
- c344bf9: Fix TS error
- 1b1ab0d: Fix type error in Drawer component
- 7706f86: Allow auth inside Vercel sandboxes

## 0.0.15

### Patch Changes

- daffc94: Export Lucide React icons from @flexkit/studio/icons
  Upgrade SWR
  Fix TS warnings related to Novel editor

## 0.0.14

### Patch Changes

- e03c4e4: Revert noExternal config for srw and @ai-sdk/react packages

## 0.0.13

### Patch Changes

- 7e0b90c: Fix bundling issue with the SWR package (Attempted import error: 'swr' does not contain a default export)

## 0.0.12

### Patch Changes

- 98eadea: Fix bug with SWR used in file not marked with use client directive

## 0.0.11

### Patch Changes

- 3d16726: Upgrade SWR package

## 0.0.10

### Patch Changes

- 3d56ae9: Upgrade dependencies

## 0.0.9

### Patch Changes

- b2d3057: Fix bug that prevented the editor component to properly update when changing scopes

## 0.0.8

### Patch Changes

- cc3d3e2: - Upgrade dependencies
  - Fix API proxy to handle streaming bodies

## 0.0.7

### Patch Changes

- df679c2: Add multi-framework Flexkit API handlers (Next.js, Astro, TanStack Start)
  - Add new `@flexkit/studio/tanstack-start` entrypoint with `createFlexkitTanStackHandler` and `createFlexkitFetchHandler`
  - Keep `@flexkit/studio/nextjs` and `@flexkit/studio/astro` handlers aligned on the shared core request proxy behavior
  - Improve React 18/19 compatibility in asset-related UI
  - Asset Manager: improve toolbar search/filter behavior used for server-side querying
  - CLI: minor improvements to spinner + shared promise utility
  - CLI: improve error handling for `sync` command

## 0.0.6

### Patch Changes

- 937bdf3: Make API handler compatible with Next.js 15+

## 0.0.5

### Patch Changes

- 526357c: Unbundle the Studio core from the extensions. Now each package is published separately to NPM.

## 0.0.4

### Patch Changes

- 9eedd67: Fix package export config

## 0.0.3

### Patch Changes

- d2693d1: Refactor dependency bundling to include Flexkit's core and extensions
  Upgrade @apollo/client to v4.x

## 0.0.2

### Patch Changes

- Updated dependencies [3964264]
  - @flexkit/core@0.0.2
  - @flexkit/asset-manager@0.0.2
  - @flexkit/desk@0.0.2
  - @flexkit/explorer@0.0.2
