const vscode = require('vscode');
const { RalphLoopManager, LoopState } = require('./ralph/ralphLoop');
const { RalphSidebarProvider } = require('./ralph/RalphSidebarProvider');
const { TelemetryService } = require('./telemetry/TelemetryService');
const { TelegramService } = require('./telegram/TelegramService');
const { scanWorkflows } = require('./telegram/scanWorkflows');
const { loadTelegramCredentials } = require('./telegram/loadCredentials');
const { createModelHandler } = require('./telegram/modelCommand');

let ralphLoop = null;
let sidebarProvider = null;
let telemetryService = null;
let telegramService = null;
let statusBarRalph = null;

function initRalphAndTelegram(context, { log, getAutoAcceptStatus, toggleAutoAccept }) {
    try {
        telemetryService = new TelemetryService({ context, log });
        ralphLoop = new RalphLoopManager({
            log,
            cdpPort: vscode.workspace.getConfiguration('autoAcceptFree').get('cdpPort', 9000),
            onStateChange: () => updateRalphStatusBar()
        });

        statusBarRalph = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 98);
        statusBarRalph.command = 'autoAntigravity.startRalphLoop';
        context.subscriptions.push(statusBarRalph);
        updateRalphStatusBar();
        statusBarRalph.show();

        const autoAcceptAdapter = {
            get isEnabled() {
                return typeof getAutoAcceptStatus === 'function' ? !!getAutoAcceptStatus() : false;
            },
            toggle: async () => {
                if (typeof toggleAutoAccept === 'function') {
                    await toggleAutoAccept();
                }
            }
        };

        sidebarProvider = new RalphSidebarProvider(
            context.extensionUri,
            ralphLoop,
            autoAcceptAdapter,
            log,
            telemetryService
        );
        context.subscriptions.push(
            vscode.window.registerWebviewViewProvider(
                RalphSidebarProvider.viewType,
                sidebarProvider,
                { webviewOptions: { retainContextWhenHidden: true } }
            )
        );

        context.subscriptions.push(
            vscode.commands.registerCommand('autoAntigravity.startRalphLoop', async () => {
                if (!ralphLoop) return;
                if (ralphLoop.getState() === LoopState.RUNNING) {
                    await ralphLoop.stop();
                } else {
                    await ralphLoop.start();
                }
                updateRalphStatusBar();
            }),
            vscode.commands.registerCommand('autoAntigravity.stopRalphLoop', async () => {
                if (!ralphLoop) return;
                await ralphLoop.stop();
                updateRalphStatusBar();
            }),
            vscode.commands.registerCommand('autoAntigravity.selectTaskFile', async () => {
                if (!ralphLoop) return;
                const uris = await vscode.window.showOpenDialog({
                    canSelectMany: false,
                    filters: { 'Markdown / Text': ['md', 'txt'] },
                    title: 'Select Task File for Ralph Loop'
                });
                if (uris && uris[0]) {
                    ralphLoop.setTaskFile(uris[0].fsPath);
                    if (sidebarProvider) sidebarProvider.updateState();
                }
            }),
            vscode.commands.registerCommand('autoAntigravity.pushNow', async () => {
                if (!ralphLoop || !ralphLoop.gitManager) return;
                try {
                    await ralphLoop.gitManager.pushCurrentBranch();
                    vscode.window.showInformationMessage('DJ Auto Accept: Pushed current branch.');
                } catch (err) {
                    vscode.window.showErrorMessage(`Push failed: ${err.message}`);
                }
            }),
            vscode.commands.registerCommand('autoAntigravity.connectTelegram', async () => {
                await connectTelegram({ context, log, autoAcceptAdapter });
            }),
            vscode.commands.registerCommand('autoAntigravity.disconnectTelegram', async () => {
                if (telegramService) {
                    telegramService.stop();
                    telegramService = null;
                    vscode.window.showInformationMessage('DJ Auto Accept: Telegram disconnected.');
                }
            })
        );

        // Auto-connect Telegram if credentials are already configured
        const creds = loadTelegramCredentials(context);
        if (creds && creds.botToken) {
            connectTelegram({ context, log, autoAcceptAdapter, silent: true }).catch(() => {});
        }
    } catch (err) {
        if (log) log(`[Ralph/Telegram] Initialization warning: ${err.message}`);
    }
}

async function connectTelegram({ context, log, autoAcceptAdapter, silent = false }) {
    const creds = loadTelegramCredentials(context);
    if (!creds || !creds.botToken) {
        if (!silent) {
            vscode.window.showWarningMessage(
                'Telegram bot token not configured. Set autoAntigravity.telegram.botToken in settings.'
            );
        }
        return;
    }

    if (telegramService) {
        telegramService.stop();
    }

    telegramService = new TelegramService({
        botToken: creds.botToken,
        allowedChatIds: creds.allowedChatIds || [],
        log,
        onStatus: () => ({
            autoAccept: autoAcceptAdapter.isEnabled,
            ralphState: ralphLoop ? ralphLoop.getState() : 'IDLE',
            iteration: ralphLoop ? ralphLoop.currentIteration : 0
        }),
        onToggleAutoAccept: async () => {
            await autoAcceptAdapter.toggle();
            return autoAcceptAdapter.isEnabled;
        },
        onModelCommand: createModelHandler({ log }),
        onScanWorkflows: () => scanWorkflows()
    });
    telegramService.start();
    if (!silent) {
        vscode.window.showInformationMessage('DJ Auto Accept: Telegram connected.');
    }
}

function updateRalphStatusBar() {
    if (!statusBarRalph || !ralphLoop) return;
    const state = ralphLoop.getState();
    switch (state) {
        case LoopState.RUNNING:
            statusBarRalph.text = `$(sync~spin) Ralph: #${ralphLoop.currentIteration}`;
            statusBarRalph.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
            statusBarRalph.tooltip = 'Ralph Loop is RUNNING — click to stop';
            break;
        case LoopState.STOPPING:
            statusBarRalph.text = '$(loading~spin) Ralph: Stopping...';
            statusBarRalph.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
            statusBarRalph.tooltip = 'Ralph Loop is stopping...';
            break;
        case LoopState.QUOTA_PAUSED:
            statusBarRalph.text = '$(watch) Ralph: Quota Paused';
            statusBarRalph.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
            statusBarRalph.tooltip = 'Ralph Loop paused — waiting for model quota reset';
            break;
        default:
            statusBarRalph.text = '$(debug-start) Ralph: IDLE';
            statusBarRalph.backgroundColor = undefined;
            statusBarRalph.tooltip = 'Ralph Loop is IDLE — click to start';
            break;
    }
    if (sidebarProvider) sidebarProvider.updateState();
}

function disposeRalphAndTelegram() {
    if (telegramService) {
        try { telegramService.stop(); } catch (e) { }
        telegramService = null;
    }
    if (ralphLoop && typeof ralphLoop.stop === 'function') {
        try { ralphLoop.stop(); } catch (e) { }
    }
}

module.exports = {
    initRalphAndTelegram,
    disposeRalphAndTelegram
};
