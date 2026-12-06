# DJ Auto Accept

An Antigravity / VS Code extension that automatically accepts agent approval prompts, terminal run confirmations, and agent actions, with a CDP Control Panel, IDE Launcher setup, Ralph Loop autonomous execution, and optional Telegram remote control.

## Features

- **Auto Accept**: Automatically accepts Antigravity approval prompts and terminal confirmations via native IDE commands and CDP DOM injection.
- **Control Panel & Background Mode**: Toggle Auto Accept, Background Mode, and inspect CDP connection status from the status bar or Control Panel.
- **IDE Launcher Setup**: Save and manage an IDE launcher configured with remote debugging enabled.
- **Diagnostics & Support Bundle**: Copy diagnostics, support bundles, or open the output log directly from the command palette.
- **Ralph Loop**: Autonomous iterative task execution with a dedicated sidebar view, task file selection, and Git branch session management.
- **Telegram Remote Control**: Optional Telegram bot integration for monitoring and controlling Auto Accept and Ralph Loop remotely.

## Development

```bash
npm install
npm test
npm run compile
```

To package a `.vsix` installer:

```bash
npm run build:vsix
```
