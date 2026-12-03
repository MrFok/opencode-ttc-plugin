# Security Policy

## Reporting a Vulnerability

If you discover a security issue, do not open a public issue.

Please report details privately to the maintainer via GitHub security advisory:

- Go to the repository `Security` tab
- Click `Report a vulnerability`

Include:

- Affected version(s)
- Reproduction steps
- Impact assessment
- Suggested remediation if available

## Response Targets

- Initial acknowledgement: within 7 days
- Triage decision: within 14 days
- Fix timeline: depends on severity and release impact

## Scope

This project is an OpenCode plugin and CLI installer helper. Reports should focus on:

- Secret exposure risks (API keys, prompt content)
- Unsafe network behavior
- Command/installer path safety
- Plugin hook behavior that could break OpenCode session safety

## Network Behavior

Socket reports network access, environment-variable access, and URL strings on the published package. The plugin sends eligible prompt text to TTC and reads configuration and the optional `TTC_API_KEY` from the environment.

The network boundary is intentionally narrow:

- Runtime compression requests are pinned to `https://api.thetokencompany.com/v1/compress`.
- Custom `TTC_BASE_URL` values are validated and rejected unless they resolve to the pinned TTC host.
- Fetch redirects are rejected with `redirect: "error"`.
- Request payloads are fail-open: if TTC is unavailable, the original prompt text continues unchanged.
- Either a saved disable or a server environment disable stops TTC requests. Unreadable or invalid settings also keep prompts in OpenCode until the settings are repaired or reset.
- Sidebar state never stores prompt text, compressed output, request bodies, or API keys.

The plugin uses OpenCode's bundled Solid and OpenTUI runtime. The npm package declares no third-party dependencies. Update OpenCode to receive security fixes for the host runtime.
