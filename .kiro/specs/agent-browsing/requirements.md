# Requirements Document

## Introduction

This feature upgrades the **Chrome Ingest** Manifest V3 extension so it can perform bidirectional data I/O with an external AI agent, allowing that agent to autonomously browse a real, logged-in browser tab as if it were a human user.

The extension already captures page content and dispatches it to configurable backends. This upgrade adds the agent role: the extension becomes the "hands and eyes" while a remote agent (the "brain") connects over a configured transport. The extension exposes structured observations of page state (indexed interactable elements, readable text, screenshots, document state) and accepts high-level, user-like action commands (navigate, click, type, scroll, select, wait, and others), executing them as simulated user interactions inside a controlled tab.

Because the agent is external and acts using the user's live sessions, the extension owns and enforces all safety policy locally: disabled by default, token authentication, a domain allowlist, an observe-only mode, a JavaScript-evaluation gate, rate limiting, sensitive-action confirmation, pause/resume, and an emergency stop. Agent activity is logged for traceability, and captured observations can flow through the extension's existing backend and history pipeline.

## Glossary

- **Remote_Agent**: The external service or model loop that decides actions and consumes observations. It is the actor that drives the session and is outside the boundary of this extension.
- **Agent_Bridge**: The service-worker module that manages the connection to the Remote_Agent, enforces safety policy, and executes action commands.
- **DOM_Agent**: The content script injected into the Controlled_Tab that performs user-like interactions and produces page observations.
- **Protocol_Codec**: The component that encodes outbound protocol messages to JSON text and decodes inbound JSON text into protocol message objects.
- **Allowlist_Matcher**: The component that decides whether a host is permitted, given the configured allowlist and the allow-all-domains flag.
- **Agent_Settings**: The persisted configuration for agent control (transport, endpoint, token, allowlist, and policy flags).
- **Activity_Log**: The persisted, append-only record of agent actions, refusals, and system events.
- **Agent_Control_Surface**: The extension user-interface surfaces (popup, side panel, options page) through which the user configures and controls agent browsing.
- **Capture_Pipeline**: The extension's existing backend-dispatch and history-recording infrastructure used for ingestion.
- **Controlled_Tab**: The browser tab the Agent_Bridge currently drives on behalf of the Remote_Agent.
- **Action_Command**: An inbound request from the Remote_Agent identifying a method and parameters to execute.
- **Observation**: Structured page-state data returned to the Remote_Agent (snapshot, extraction, page state, or screenshot).
- **Snapshot**: An Observation listing visible interactable elements, each assigned a numeric reference for the current page state.
- **Element_Reference**: A numeric identifier assigned to an element within a Snapshot, used to target actions without brittle selectors.
- **State_Changing_Method**: An Action_Command method that mutates page or browser state (for example navigate, click, type, scroll, select, evaluate, or tab mutation).
- **Observation_Method**: An Action_Command method that only reads state (for example getState, snapshot, extract, screenshot, ping, waitFor, or tabs.list).
- **Sensitive_Action**: A State_Changing_Method whose consequences are high-impact, defined as navigation to a host different from the current page host, file upload, and JavaScript evaluation.
- **Observe_Only_Mode**: A policy state in which the Agent_Bridge permits Observation_Methods and refuses State_Changing_Methods.

## Requirements

### Requirement 1: Configure agent control with safe defaults

**User Story:** As a user, I want agent browser control to be disabled and restricted by default, so that no remote agent can act on my browser without my explicit setup.

#### Acceptance Criteria

1. THE Agent_Settings SHALL default the enabled flag to false.
2. THE Agent_Settings SHALL default Observe_Only_Mode to true.
3. THE Agent_Settings SHALL default the JavaScript-evaluation permission to false.
4. THE Agent_Settings SHALL default the allow-all-domains flag to false.
5. WHEN a user saves agent configuration, THE Agent_Settings SHALL persist the transport, endpoint, allowlist, and policy flags to synchronized storage.
6. IF persisting agent configuration fails, THEN THE Agent_Control_Surface SHALL notify the user of the failure and the configuration value that was not saved.
7. THE Agent_Settings SHALL persist the authentication token to local storage separately from the synchronized configuration.
8. WHEN the Agent_Control_Surface requests the agent configuration, THE Agent_Settings SHALL return the authentication token as a masked hint instead of the raw token value.

### Requirement 2: Connect to a remote agent over a configured transport

**User Story:** As a user, I want the extension to connect to my external agent over WebSocket or HTTP long-poll, so that the agent can exchange commands and observations with the browser.

#### Acceptance Criteria

1. WHILE agent control is enabled AND an endpoint is configured, WHEN a user initiates a connection, THE Agent_Bridge SHALL open a channel using the configured transport.
2. WHERE the configured transport is WebSocket, THE Agent_Bridge SHALL establish a WebSocket connection to the configured endpoint.
3. WHERE the configured transport is HTTP long-poll, THE Agent_Bridge SHALL request inbound Action_Commands from the configured endpoint over HTTP and post responses back to the same endpoint.
4. WHEN the channel opens successfully, THE Agent_Bridge SHALL send a hello message containing the protocol version and the current capability set.
5. IF agent control is disabled WHEN a connection is initiated, THEN THE Agent_Bridge SHALL refuse the connection and return a descriptive error.
6. IF no endpoint is configured WHEN a connection is initiated, THEN THE Agent_Bridge SHALL refuse the connection and return a descriptive error.

### Requirement 3: Authenticate the agent channel with a bearer token

**User Story:** As a user, I want every connection authenticated with a token, so that only my agent server can drive the browser.

#### Acceptance Criteria

1. WHERE an authentication token is configured AND the transport is WebSocket, THE Agent_Bridge SHALL include the token as a query parameter on the connection URL.
2. WHERE an authentication token is configured AND the transport is HTTP long-poll, THE Agent_Bridge SHALL include the token as a Bearer Authorization header on each request.
3. IF an inbound message carries a token that does not equal the configured token, THEN THE Agent_Bridge SHALL reject the message with an authentication error.
4. WHEN a user requests token generation, THE Agent_Settings SHALL produce a random token of at least 24 bytes of entropy.

### Requirement 4: Maintain and recover the agent connection

**User Story:** As a user, I want the connection to recover automatically when I allow it, so that long-running autonomous sessions survive transient drops.

#### Acceptance Criteria

1. WHILE agent control is running AND auto-reconnect is enabled, IF the channel closes unexpectedly, THEN THE Agent_Bridge SHALL attempt to reopen the channel within 2 seconds.
2. WHILE auto-reconnect is disabled, IF the channel closes, THEN THE Agent_Bridge SHALL remain disconnected and report disconnected status.
3. WHEN the browser starts WHILE agent control is enabled AND auto-connect-on-startup is enabled, THE Agent_Bridge SHALL establish the channel automatically.

### Requirement 5: Validate and route inbound action commands

**User Story:** As a user, I want every command validated before execution, so that only known, well-formed actions run against my browser.

#### Acceptance Criteria

1. WHEN an Action_Command is received, THE Agent_Bridge SHALL verify that the requested method is a member of the supported method set.
2. IF a received method is not a member of the supported method set, THEN THE Agent_Bridge SHALL respond with an error that identifies the unknown method.
3. WHEN a valid Action_Command completes, THE Agent_Bridge SHALL respond with a result correlated to the request identifier of the Action_Command.
4. IF execution of an Action_Command raises an error, THEN THE Agent_Bridge SHALL respond with a serializable error correlated to the request identifier of the Action_Command.

### Requirement 6: Encode and decode protocol messages

**User Story:** As an agent developer, I want a stable JSON message format for requests, responses, and events, so that my server can communicate reliably with the extension.

#### Acceptance Criteria

1. THE Protocol_Codec SHALL encode each outbound request, response, and event as a JSON text message.
2. WHEN a JSON text message is received, THE Protocol_Codec SHALL decode the message into a protocol message object.
3. IF an inbound message is not valid JSON, THEN THE Protocol_Codec SHALL discard the message without executing an Action_Command.
4. FOR ALL valid protocol messages, encoding a message and then decoding the encoded text SHALL produce a protocol message equivalent to the original message (round-trip property).

### Requirement 7: Execute navigation and history actions

**User Story:** As a remote agent, I want to navigate and use browser history, so that I can move through a site like a user.

#### Acceptance Criteria

1. WHEN the Remote_Agent requests navigation to a URL, THE Agent_Bridge SHALL load the URL in the Controlled_Tab.
2. WHILE wait-for-load is requested, WHEN navigation begins, THE Agent_Bridge SHALL return control after the Controlled_Tab reaches the complete load state or after the navigation timeout elapses.
3. THE Agent_Bridge SHALL cap the navigation load wait at 30000 milliseconds.
4. WHEN the Remote_Agent requests a back, forward, or reload action, THE Agent_Bridge SHALL perform the corresponding history action on the Controlled_Tab.
5. IF a back or forward action has no available history entry, THEN THE Agent_Bridge SHALL respond with a descriptive error.
6. IF navigation setup fails before the load completes, THEN THE Agent_Bridge SHALL respond with a descriptive error correlated to the request identifier.

### Requirement 8: Execute user-like DOM interactions

**User Story:** As a remote agent, I want to click, type, press keys, scroll, hover, and select options, so that I can operate page controls the way a person does.

#### Acceptance Criteria

1. WHEN the Remote_Agent requests a click on a target element, THE DOM_Agent SHALL dispatch pointer, mouse, and click events to the resolved element.
2. WHEN the Remote_Agent requests text entry into a target element, THE DOM_Agent SHALL set the element value and dispatch input and change events.
3. WHERE a per-character delay is requested during text entry, THE DOM_Agent SHALL dispatch a keydown, an input, and a keyup event for each character.
4. WHEN the Remote_Agent requests a key press, THE DOM_Agent SHALL dispatch keydown, keypress, and keyup events for the specified key.
5. WHEN the Remote_Agent requests scrolling, THE DOM_Agent SHALL scroll the page or bring the target element into view.
6. WHILE the target element is a select element, WHEN the Remote_Agent requests selection of an option, THE DOM_Agent SHALL set the matching option and dispatch input and change events.
7. WHEN the Remote_Agent requests a hover, THE DOM_Agent SHALL dispatch pointerover, mouseover, and mousemove events to the resolved element.

### Requirement 9: Resolve element targets for actions

**User Story:** As a remote agent, I want to target elements by reference, selector, or text, so that I can act without constructing fragile selectors.

#### Acceptance Criteria

1. WHERE an Action_Command specifies a numeric Element_Reference, THE DOM_Agent SHALL resolve the element recorded for that Element_Reference in the most recent Snapshot.
2. WHERE an Action_Command specifies a CSS selector, THE DOM_Agent SHALL resolve the first element that matches the selector.
3. WHERE an Action_Command specifies target text, THE DOM_Agent SHALL resolve the visible interactable element whose accessible name matches the target text.
4. IF a referenced element is absent from the current page state or detached from the document, THEN THE DOM_Agent SHALL respond with an error that requests a fresh Snapshot and reports the current document state.
5. IF an Action_Command specifies no Element_Reference, selector, or text for a targeted action, THEN THE DOM_Agent SHALL respond with a descriptive error.

### Requirement 10: Produce an indexed snapshot observation

**User Story:** As a remote agent, I want an indexed list of interactable elements, so that I can reason over the page and reference elements by number.

#### Acceptance Criteria

1. WHEN the Remote_Agent requests a Snapshot, THE DOM_Agent SHALL return a list of visible interactable elements, each with an Element_Reference, a role, an accessible name, and a bounding rectangle.
2. THE DOM_Agent SHALL assign a unique Element_Reference to each element within a single Snapshot.
3. WHERE viewport-only is requested, THE DOM_Agent SHALL include only elements located within the current viewport.
4. WHERE page text is requested, THE DOM_Agent SHALL include the readable text content of the page.
5. THE DOM_Agent SHALL limit the number of returned elements to the requested maximum.

### Requirement 11: Produce page-state, extraction, and screenshot observations

**User Story:** As a remote agent, I want page state, readable text, and screenshots, so that I can observe the page through both structured and visual channels.

#### Acceptance Criteria

1. WHEN the Remote_Agent requests page state, THE DOM_Agent SHALL return the URL, title, ready state, scroll position, viewport size, and modal presence of the Controlled_Tab.
2. WHEN the Remote_Agent requests extraction, THE DOM_Agent SHALL return the page URL, title, and readable text.
3. WHERE raw HTML is requested during extraction, THE DOM_Agent SHALL include the document HTML.
4. WHEN the Remote_Agent requests a screenshot, THE Agent_Bridge SHALL capture the visible area of the Controlled_Tab as an image data URL.
5. WHERE numbered marks are requested during a screenshot, THE Agent_Bridge SHALL overlay Element_References on interactable elements before capture and remove the overlay after capture.
6. IF the Element_Reference overlay fails to apply WHEN numbered marks are requested, THEN THE Agent_Bridge SHALL capture the screenshot without marks and return a successful result.

### Requirement 12: Enforce the domain allowlist

**User Story:** As a user, I want to restrict where the agent can go, so that the agent acts only on sites I approve.

#### Acceptance Criteria

1. WHILE the allow-all-domains flag is disabled, WHEN a host is evaluated, THE Allowlist_Matcher SHALL permit the host only when the host matches an allowlist entry.
2. WHERE the allow-all-domains flag is enabled, THE Allowlist_Matcher SHALL permit any host.
3. WHERE an allowlist entry begins with a leading-wildcard prefix, THE Allowlist_Matcher SHALL match the base domain and any subdomain of the base domain.
4. THE Allowlist_Matcher SHALL compare hosts without case sensitivity.
5. IF the Remote_Agent requests navigation or tab creation to a host that the Allowlist_Matcher does not permit, THEN THE Agent_Bridge SHALL refuse the request and respond with an error.
6. IF the Remote_Agent requests a State_Changing_Method on a Controlled_Tab whose host the Allowlist_Matcher does not permit, THEN THE Agent_Bridge SHALL refuse the action and respond with an error.

### Requirement 13: Enforce observe-only mode

**User Story:** As a user, I want an observe-only mode, so that the agent can read pages without changing anything until I trust it.

#### Acceptance Criteria

1. WHILE Observe_Only_Mode is enabled, IF the Remote_Agent requests a State_Changing_Method, THEN THE Agent_Bridge SHALL refuse the method and respond with an error.
2. WHILE Observe_Only_Mode is enabled, WHEN the Remote_Agent requests an Observation_Method, THE Agent_Bridge SHALL execute the method.

### Requirement 14: Gate JavaScript evaluation

**User Story:** As a user, I want arbitrary JavaScript evaluation off by default, so that the agent cannot run code in my pages unless I allow it.

#### Acceptance Criteria

1. WHILE the JavaScript-evaluation permission is disabled, IF the Remote_Agent requests evaluation, THEN THE Agent_Bridge SHALL refuse the request and respond with an error.
2. WHERE the JavaScript-evaluation permission is enabled, WHEN the Remote_Agent requests evaluation of an expression, THE Agent_Bridge SHALL execute the expression in the Controlled_Tab and return the serializable result.
3. IF an evaluation request contains no expression, THEN THE Agent_Bridge SHALL respond with a descriptive error.

### Requirement 15: Rate-limit agent actions

**User Story:** As a user, I want a ceiling on action frequency, so that a runaway agent cannot flood my browser.

#### Acceptance Criteria

1. WHEN the count of executed actions within a 1-second window reaches the configured maximum, THE Agent_Bridge SHALL refuse further actions until the window advances.
2. THE Agent_Settings SHALL default the maximum actions per second to 8.
3. WHEN the Agent_Bridge refuses an action because of the rate limit, THE Agent_Bridge SHALL respond with a rate-limit error.

### Requirement 16: Confirm sensitive actions

**User Story:** As a user, I want to approve high-impact actions before they run, so that I retain control over consequential operations.

#### Acceptance Criteria

1. WHERE confirmation-required mode is enabled, WHEN the Remote_Agent requests a Sensitive_Action, THE Agent_Bridge SHALL request user approval before execution.
2. WHILE a Sensitive_Action awaits approval, THE Agent_Bridge SHALL withhold execution of that Sensitive_Action.
3. IF the user declines a Sensitive_Action, THEN THE Agent_Bridge SHALL refuse the action without executing it and respond with a declined error.
4. IF the user does not respond to an approval request within the configured confirmation timeout, THEN THE Agent_Bridge SHALL refuse the action without executing it and respond with a timeout error.

### Requirement 17: Pause, resume, and emergency stop

**User Story:** As a user, I want to pause, resume, and immediately stop the agent, so that I can intervene at any moment.

#### Acceptance Criteria

1. WHEN the user activates the emergency stop, THE Agent_Bridge SHALL close the channel and cease executing further Action_Commands.
2. WHILE agent control is paused, IF the Remote_Agent requests a State_Changing_Method, THEN THE Agent_Bridge SHALL refuse the method and respond with a paused error.
3. WHILE agent control is paused, WHEN the Remote_Agent requests an Observation_Method, THE Agent_Bridge SHALL execute the method.
4. WHEN the user resumes agent control, THE Agent_Bridge SHALL resume executing State_Changing_Methods.
5. THE Agent_Control_Surface SHALL provide a stop control that terminates agent control.
6. WHEN agent control terminates, THE DOM_Agent SHALL remove any Element_Reference overlays from the Controlled_Tab.

### Requirement 18: Manage the controlled tab and tab isolation

**User Story:** As a user, I want the agent to use a dedicated tab by default, so that its activity stays isolated from my other browsing.

#### Acceptance Criteria

1. WHERE the use-active-tab flag is disabled, THE Agent_Bridge SHALL create a dedicated tab for the Controlled_Tab.
2. WHERE the use-active-tab flag is enabled, THE Agent_Bridge SHALL designate the currently active tab as the Controlled_Tab.
3. WHEN the Controlled_Tab is closed, THE Agent_Bridge SHALL clear the Controlled_Tab reference.
4. WHEN the Remote_Agent requests the tab list, THE Agent_Bridge SHALL return open tabs with their identifiers, URLs, titles, and a controlled flag.
5. WHEN the Remote_Agent requests tab creation, activation, or closing, THE Agent_Bridge SHALL perform the corresponding tab operation.

### Requirement 19: Record agent activity and surface status

**User Story:** As a user, I want a log of every action and the current status, so that I can audit what the agent did and see whether it is live.

#### Acceptance Criteria

1. WHEN the Agent_Bridge executes or refuses an Action_Command, THE Activity_Log SHALL append an entry recording the method, the outcome, and a timestamp.
2. WHEN an Activity_Log entry records text input, THE Activity_Log SHALL truncate the recorded text to at most 80 characters.
3. THE Activity_Log SHALL retain at most the configured number of entries.
4. WHEN the agent status changes, THE Agent_Bridge SHALL broadcast the status to the open Agent_Control_Surface.
5. WHEN the user requests log clearing, THE Activity_Log SHALL remove all stored entries.

### Requirement 20: Recover from content-script and timeout failures

**User Story:** As a user, I want the extension to recover from missing content scripts and stalled waits, so that the autonomous session keeps running without manual repair.

#### Acceptance Criteria

1. IF the Controlled_Tab has no reachable DOM_Agent WHEN an action is dispatched, THEN THE Agent_Bridge SHALL inject the DOM_Agent and retry the action one time.
2. IF the DOM_Agent remains unreachable after one retry, THEN THE Agent_Bridge SHALL respond with a descriptive error.
3. WHEN the Remote_Agent requests a wait condition, THE DOM_Agent SHALL resolve when the condition is met or respond with a timeout error after the wait timeout elapses.
4. THE DOM_Agent SHALL cap a wait timeout at 30000 milliseconds.

### Requirement 21: Sustain the autonomous action-observation loop with task framing

**User Story:** As an operator, I want the extension to sustain a continuous observe-act loop tied to a task label, so that the remote agent can pursue a goal autonomously and I can trace the session.

#### Acceptance Criteria

1. WHILE the channel is connected, THE Agent_Bridge SHALL accept and process inbound Action_Commands continuously.
2. IF processing an individual Action_Command fails, THEN THE Agent_Bridge SHALL respond with an error for that Action_Command and keep the channel connected for subsequent Action_Commands.
3. WHEN the Controlled_Tab completes a navigation, THE Agent_Bridge SHALL emit a navigation event to the Remote_Agent.
4. WHERE a task label is set, THE Agent_Bridge SHALL attach the task label to the Activity_Log entries recorded during the session.
5. WHEN the Remote_Agent requests an Observation after a State_Changing_Method, THE DOM_Agent SHALL return state that reflects the post-action document.

### Requirement 22: Reuse the existing capture, backend, and history infrastructure

**User Story:** As a user, I want agent-captured content to flow through the existing backend and history pipeline, so that observations can be ingested without separate plumbing.

#### Acceptance Criteria

1. WHERE the Remote_Agent requests ingestion of captured content, THE Agent_Bridge SHALL dispatch the captured content through the Capture_Pipeline.
2. WHEN captured content is dispatched through the Capture_Pipeline, THE Capture_Pipeline SHALL record the dispatch result in the existing history store.
3. IF the history store is unavailable WHEN recording a dispatch result, THEN THE Capture_Pipeline SHALL complete the content dispatch and report the recording failure.
4. THE Agent_Bridge SHALL reuse the existing host-permission model to authorize agent-controlled domains.
