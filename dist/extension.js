"use strict";
var __getOwnPropNames = Object.getOwnPropertyNames;
var __commonJS = (cb, mod) => function __require() {
  return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};

// src/ralph/CdpClient.js
var require_CdpClient = __commonJS({
  "src/ralph/CdpClient.js"(exports2, module2) {
    "use strict";
    var vscode2 = require("vscode");
    var http2 = require("http");
    var CdpClient = class {
      constructor(logFn) {
        this.log = logFn || (() => {
        });
        this._discoveredCdpPort = null;
        this._lastAgentTargetWsUrl = null;
      }
      _addLog(msg, level = "info") {
        this.log(msg, level);
      }
      setLastAgentTargetWsUrl(url) {
        this._lastAgentTargetWsUrl = url;
      }
      getLastAgentTargetWsUrl() {
        return this._lastAgentTargetWsUrl;
      }
      getCdpPort() {
        return vscode2.workspace.getConfiguration("autoAntigravity").get("autoAccept.cdpPort", 9559);
      }
      pingPort(port) {
        return new Promise((resolve) => {
          const req = http2.get({ hostname: "127.0.0.1", port, path: "/json/version", timeout: 800 }, (res) => {
            res.on("data", () => {
            });
            res.on("end", () => resolve(true));
          });
          req.on("error", () => resolve(false));
          req.on("timeout", () => {
            req.destroy();
            resolve(false);
          });
        });
      }
      async findActiveCdpPort() {
        if (this._discoveredCdpPort && await this.pingPort(this._discoveredCdpPort)) {
          return this._discoveredCdpPort;
        }
        const configPort = this.getCdpPort();
        if (await this.pingPort(configPort)) {
          this._discoveredCdpPort = configPort;
          return configPort;
        }
        const scanRange = 100;
        const startPort = Math.max(1024, configPort - scanRange);
        const endPort = Math.min(65535, configPort + scanRange);
        const batchSize = 20;
        for (let base = startPort; base <= endPort; base += batchSize) {
          const ports = [];
          for (let p = base; p < Math.min(base + batchSize, endPort + 1); p++) {
            if (p === configPort)
              continue;
            ports.push(p);
          }
          const results = await Promise.all(
            ports.map(async (p) => ({ port: p, ok: await this.pingPort(p) }))
          );
          const found = results.find((r) => r.ok);
          if (found) {
            this._addLog(`[Ralph] \u2713 CDP \uD3EC\uD2B8 \uC790\uB3D9 \uAC10\uC9C0: ${found.port} (\uC124\uC815: ${configPort})`);
            this._discoveredCdpPort = found.port;
            return found.port;
          }
        }
        return null;
      }
      getTargets(port) {
        return new Promise((resolve, reject) => {
          const req = http2.get({ hostname: "127.0.0.1", port, path: "/json", timeout: 3e3 }, (res) => {
            let data = "";
            res.on("data", (chunk) => data += chunk);
            res.on("end", () => {
              try {
                resolve(JSON.parse(data));
              } catch (e) {
                reject(e);
              }
            });
          });
          req.on("error", reject);
          req.on("timeout", () => {
            req.destroy();
            reject(new Error("timeout"));
          });
        });
      }
      async sendCommand(targetWsUrl, method, params, timeout = 1e4) {
        return new Promise((resolve, reject) => {
          const net = require("net");
          const crypto = require("crypto");
          const parsed = new URL(targetWsUrl);
          const port = parsed.port || 80;
          const key = crypto.randomBytes(16).toString("base64");
          const socket = net.createConnection({ host: parsed.hostname, port }, () => {
            const path2 = parsed.pathname + parsed.search;
            const req = [
              `GET ${path2} HTTP/1.1`,
              `Host: ${parsed.hostname}:${port}`,
              `Upgrade: websocket`,
              `Connection: Upgrade`,
              `Sec-WebSocket-Key: ${key}`,
              `Sec-WebSocket-Version: 13`,
              "",
              ""
            ].join("\r\n");
            socket.write(req);
          });
          let upgraded = false;
          let buffer = Buffer.alloc(0);
          let msgId = 1;
          const timer = setTimeout(() => {
            try {
              socket.destroy();
            } catch (e) {
            }
            reject(new Error(`CDP ${method} timeout`));
          }, timeout);
          const sendWsFrame = (data) => {
            const crypto2 = require("crypto");
            const payload = Buffer.from(data, "utf-8");
            const maskKey = crypto2.randomBytes(4);
            let header;
            if (payload.length < 126) {
              header = Buffer.alloc(2);
              header[0] = 129;
              header[1] = 128 | payload.length;
            } else if (payload.length < 65536) {
              header = Buffer.alloc(4);
              header[0] = 129;
              header[1] = 128 | 126;
              header.writeUInt16BE(payload.length, 2);
            } else {
              header = Buffer.alloc(10);
              header[0] = 129;
              header[1] = 128 | 127;
              header.writeBigUInt64BE(BigInt(payload.length), 2);
            }
            const masked = Buffer.alloc(payload.length);
            for (let i = 0; i < payload.length; i++) {
              masked[i] = payload[i] ^ maskKey[i & 3];
            }
            socket.write(Buffer.concat([header, maskKey, masked]));
          };
          socket.on("data", (data) => {
            buffer = Buffer.concat([buffer, data]);
            if (!upgraded) {
              const headerEnd = buffer.indexOf("\r\n\r\n");
              if (headerEnd === -1)
                return;
              const header = buffer.slice(0, headerEnd).toString();
              if (!header.includes("101")) {
                clearTimeout(timer);
                socket.destroy();
                reject(new Error("WebSocket upgrade failed"));
                return;
              }
              upgraded = true;
              buffer = buffer.slice(headerEnd + 4);
              const cmd = JSON.stringify({ id: msgId, method, params });
              sendWsFrame(cmd);
              if (buffer.length > 0)
                tryParseResponse();
              return;
            }
            tryParseResponse();
          });
          function tryParseResponse() {
            while (buffer.length >= 2) {
              const secondByte = buffer[1];
              const isMasked = (secondByte & 128) !== 0;
              let payloadLen = secondByte & 127;
              let offset = 2;
              if (payloadLen === 126) {
                if (buffer.length < 4)
                  return;
                payloadLen = buffer.readUInt16BE(2);
                offset = 4;
              } else if (payloadLen === 127) {
                if (buffer.length < 10)
                  return;
                payloadLen = Number(buffer.readBigUInt64BE(2));
                offset = 10;
              }
              if (isMasked)
                offset += 4;
              if (buffer.length < offset + payloadLen)
                return;
              let payload = buffer.slice(offset, offset + payloadLen);
              if (isMasked) {
                const mask = buffer.slice(offset - 4, offset);
                for (let i = 0; i < payload.length; i++) {
                  payload[i] ^= mask[i & 3];
                }
              }
              buffer = buffer.slice(offset + payloadLen);
              try {
                const msg = JSON.parse(payload.toString());
                if (msg.id === msgId) {
                  clearTimeout(timer);
                  try {
                    socket.destroy();
                  } catch (e) {
                  }
                  if (msg.error) {
                    reject(new Error(msg.error.message || JSON.stringify(msg.error)));
                  } else {
                    resolve(msg.result);
                  }
                  return;
                }
              } catch (e) {
              }
            }
          }
          socket.on("error", (err) => {
            clearTimeout(timer);
            reject(err);
          });
          socket.on("close", () => {
            clearTimeout(timer);
            reject(new Error("Connection closed before response"));
          });
        });
      }
      async evaluateOnTarget(targetWsUrl, expression, timeout = 1e4) {
        return this.sendCommand(targetWsUrl, "Runtime.evaluate", {
          expression,
          returnByValue: true
        }, timeout);
      }
      async findMainTarget(verbose = false) {
        const cdpPort2 = await this.findActiveCdpPort();
        if (!cdpPort2) {
          throw new Error("CDP \uD3EC\uD2B8 \uC5C6\uC74C \u2014 \uC124\uC815 \uD3EC\uD2B8(" + this.getCdpPort() + ") \uBC0F \uADFC\uCC98 \uD3EC\uD2B8 \uC2A4\uCE94 \uC2E4\uD328");
        }
        let targets;
        try {
          targets = await this.getTargets(cdpPort2);
        } catch (e) {
          throw new Error("CDP \uD0C0\uAC9F \uC870\uD68C \uC2E4\uD328 (port " + cdpPort2 + "): " + e.message);
        }
        const workspaceName = vscode2.workspace.workspaceFolders && vscode2.workspace.workspaceFolders.length > 0 ? vscode2.workspace.workspaceFolders[0].name : "";
        if (verbose) {
          this._addLog('[Ralph] \uC6CC\uD06C\uC2A4\uD398\uC774\uC2A4: "' + workspaceName + '", CDP \uD0C0\uAC9F \uC218: ' + targets.length);
        }
        const pageTargets = targets.filter((t) => t.type === "page");
        if (verbose) {
          for (const t of pageTargets) {
            this._addLog("[Ralph]   \uD0C0\uAC9F: " + (t.title || "no-title").substring(0, 70));
          }
        }
        let mainTarget = null;
        if (workspaceName) {
          mainTarget = pageTargets.find((t) => t.url && t.url.includes("workbench.html") && !t.url.includes("jetski-agent") && t.title && t.title.includes(workspaceName));
        }
        if (!mainTarget) {
          mainTarget = pageTargets.find((t) => t.url && t.url.includes("workbench.html") && !t.url.includes("jetski-agent"));
          if (mainTarget && verbose) {
            this._addLog("[Ralph] \u26A0 \uC6CC\uD06C\uC2A4\uD398\uC774\uC2A4 \uB9E4\uCE6D \uC2E4\uD328 \u2014 \uCCAB \uBC88\uC9F8 workbench \uD0C0\uAC9F \uC0AC\uC6A9", "warn");
          }
        }
        if (!mainTarget) {
          mainTarget = pageTargets.find((t) => t.webSocketDebuggerUrl);
        }
        if (!mainTarget || !mainTarget.webSocketDebuggerUrl) {
          throw new Error("CDP \uD0C0\uAC9F \uC5C6\uC74C (" + targets.length + "\uAC1C \uC911 page \uC5C6\uC74C)");
        }
        if (verbose) {
          this._addLog("[Ralph] \u2705 \uC120\uD0DD\uB41C \uD0C0\uAC9F: " + (mainTarget.title || "").substring(0, 60));
        }
        return mainTarget;
      }
      async findAllWorkbenchTargets() {
        const cdpPort2 = await this.findActiveCdpPort();
        if (!cdpPort2)
          return [];
        let targets;
        try {
          targets = await this.getTargets(cdpPort2);
        } catch (e) {
          return [];
        }
        const workspaceName = vscode2.workspace.workspaceFolders && vscode2.workspace.workspaceFolders.length > 0 ? vscode2.workspace.workspaceFolders[0].name : "";
        let filtered = targets.filter((t) => t.type === "page" && t.url && t.url.includes("workbench.html") && !t.url.includes("jetski-agent") && t.webSocketDebuggerUrl);
        if (workspaceName) {
          const wsFiltered = filtered.filter((t) => t.title && t.title.includes(workspaceName));
          if (wsFiltered.length > 0) {
            filtered = wsFiltered;
          }
        }
        return filtered;
      }
      async cancelAllActiveConversations() {
        const cdpPort2 = await this.findActiveCdpPort();
        if (!cdpPort2) {
          this._addLog(`[Ralph] \u274C cancelAllActiveConversations: CDP \uD3EC\uD2B8 \uC5C6\uC74C \u2014 \uC2A4\uCE94 \uC2E4\uD328`, "error");
          return { cancelled: 0, total: 0 };
        }
        let targets;
        try {
          targets = await this.getTargets(cdpPort2);
        } catch (e) {
          this._addLog(`[Ralph] \u274C cancelAllActiveConversations: CDP \uD0C0\uAC9F \uC870\uD68C \uC2E4\uD328 \u2014 ${e.message}`, "error");
          return { cancelled: 0, total: 0 };
        }
        const pageTargets = targets.filter((t) => t.type === "page" && t.webSocketDebuggerUrl);
        const total = pageTargets.length;
        let cancelled = 0;
        this._addLog(`[Ralph] \u{1F50D} cancelAllActiveConversations: ${total}\uAC1C page \uD0C0\uAC9F \uAC80\uC0AC \uC2DC\uC791`);
        const cancelExpression = [
          "(function() {",
          '  var btn = document.querySelector("[data-tooltip-id=input-send-button-cancel-tooltip]");',
          "  if (btn) {",
          "    btn.click();",
          "    return JSON.stringify({ clicked: true });",
          "  }",
          "  return JSON.stringify({ clicked: false });",
          "})()"
        ].join("\n");
        for (const target of pageTargets) {
          const targetLabel = (target.title || target.url || "unknown").substring(0, 60);
          try {
            const result = await this.evaluateOnTarget(target.webSocketDebuggerUrl, cancelExpression, 5e3);
            if (result && result.result && result.result.value) {
              const parsed = JSON.parse(result.result.value);
              if (parsed.clicked) {
                cancelled++;
                this._addLog(`[Ralph] \u2705 Cancel \uD074\uB9AD \uC131\uACF5: ${targetLabel}`);
              } else {
                this._addLog(`[Ralph] \u23ED Cancel \uBC84\uD2BC \uC5C6\uC74C (\uC720\uD734 \uC0C1\uD0DC): ${targetLabel}`);
              }
            } else {
              this._addLog(`[Ralph] \u23ED \uD3C9\uAC00 \uACB0\uACFC \uC5C6\uC74C: ${targetLabel}`);
            }
          } catch (e) {
            this._addLog(`[Ralph] \u26A0 \uD0C0\uAC9F \uCC98\uB9AC \uC5D0\uB7EC \uBB34\uC2DC: ${targetLabel} \u2014 ${e.message}`, "warn");
          }
        }
        this._addLog(`[Ralph] \u{1F4CA} cancelAllActiveConversations \uC644\uB8CC: ${cancelled}/${total}\uAC1C \uB300\uD654 \uCDE8\uC18C\uB428`);
        return { cancelled, total };
      }
      async isAgentBusy(targetWsUrl, diagnostic = false) {
        try {
          const expr = diagnostic ? [
            "(function() {",
            '  var btns = document.querySelectorAll("button");',
            "  var all = [];",
            "  for (var i = 0; i < btns.length; i++) {",
            "    var b = btns[i];",
            "    var rect = b.getBoundingClientRect();",
            "    if (rect.width === 0 || rect.height === 0) continue;",
            '    var label = b.getAttribute("aria-label") || "";',
            '    var title = b.getAttribute("title") || "";',
            '    var text = (b.textContent || "").trim().substring(0, 20);',
            '    var cls = (b.className || "").substring(0, 40);',
            '    var info = label || title || text || cls || "(empty)";',
            '    if (!label && !title && !text && b.querySelector("svg")) {',
            '      var svg = b.querySelector("svg");',
            '      var pc = svg.querySelectorAll("path").length;',
            '      var rc = svg.querySelectorAll("rect").length;',
            '      var sz = Math.round(rect.width) + "x" + Math.round(rect.height);',
            '      info += " [SVG:p=" + pc + ",r=" + rc + ",sz=" + sz + "," + (b.innerHTML || "").replace(/\\s+/g," ").substring(0,60) + "]";',
            "    }",
            "    all.push(info);",
            "  }",
            "  var inputInfo = {};",
            '  var chatInput = document.querySelector(".cursor-text[contenteditable]");',
            "  if (chatInput) {",
            "    var ir = chatInput.getBoundingClientRect();",
            "    inputInfo.found = true;",
            "    inputInfo.visible = ir.width > 0 && ir.height > 0;",
            '    inputInfo.disabled = chatInput.getAttribute("aria-disabled") === "true";',
            '    inputInfo.readonly = chatInput.getAttribute("aria-readonly") === "true" || chatInput.getAttribute("contenteditable") === "false";',
            '    inputInfo.hasContent = (chatInput.textContent || "").trim().length > 0;',
            '    inputInfo.cls = (chatInput.className || "").substring(0, 60);',
            "  } else {",
            "    inputInfo.found = false;",
            '    var ces = document.querySelectorAll("[contenteditable]");',
            "    inputInfo.totalContentEditable = ces.length;",
            "  }",
            "  return JSON.stringify({ buttons: all, inputState: inputInfo });",
            "})()"
          ].join("\n") : [
            "(function() {",
            '  var bodyText = document.body.innerText || "";',
            '  if (bodyText.includes("Model quota reached") && bodyText.includes("refresh on")) {',
            "    var match = bodyText.match(/refresh on (.*?)\\./);",
            "    if (match) {",
            '      return JSON.stringify({ busy: true, reason: "quota", refreshTime: match[1] });',
            "    }",
            "  }",
            '  var cancelDiv = document.querySelector("[data-tooltip-id=input-send-button-cancel-tooltip]");',
            "  if (cancelDiv) {",
            '    return JSON.stringify({ busy: true, reason: "cancel_btn_present", detail: "Cancel/Stop div found" });',
            "  }",
            '  var sendBtn = document.querySelector("button[data-tooltip-id=input-send-button-send-tooltip]");',
            "  if (sendBtn) {",
            '    var isDisabled = sendBtn.disabled || sendBtn.hasAttribute("disabled");',
            "    if (isDisabled) {",
            '      var chatInput = document.querySelector(".cursor-text[contenteditable]");',
            '      var hasText = chatInput && (chatInput.textContent || "").trim().length > 0;',
            "      if (!hasText) {",
            '        return JSON.stringify({ busy: false, reason: "send_btn_disabled_no_text", detail: "Send button disabled due to empty input \u2014 agent is idle" });',
            "      }",
            '      return JSON.stringify({ busy: true, reason: "send_btn_disabled", detail: "Send button is disabled" });',
            "    } else {",
            '      return JSON.stringify({ busy: false, detail: "send_btn_enabled" });',
            "    }",
            "  }",
            '  return JSON.stringify({ busy: true, reason: "no_btn_found", detail: "Neither send nor cancel button found" });',
            "})()"
          ].join("\n");
          const result = await this.sendCommand(targetWsUrl, "Runtime.evaluate", {
            expression: expr,
            returnByValue: true
          }, 5e3);
          var val = result && result.result && result.result.value;
          if (!val)
            return diagnostic ? { buttons: [] } : { busy: true, reason: "no_result" };
          try {
            return JSON.parse(val);
          } catch (e) {
            return diagnostic ? { buttons: [] } : { busy: true, reason: "parse_error" };
          }
        } catch (e) {
          return diagnostic ? { buttons: [] } : { busy: true, reason: "cdp_error", detail: e.message };
        }
      }
      async getLastAgentResponse() {
        let wsUrl = this._lastAgentTargetWsUrl;
        if (!wsUrl) {
          try {
            const target = await this.findMainTarget(false);
            if (target && target.webSocketDebuggerUrl) {
              wsUrl = target.webSocketDebuggerUrl;
            } else {
              return null;
            }
          } catch (e) {
            this._addLog(`[Ralph] \u26A0 _getLastAgentResponse: CDP \uD0C0\uAC9F \uC5C6\uC74C \u2014 ${e.message}`, "warn");
            return null;
          }
        }
        try {
          const result = await this.evaluateOnTarget(wsUrl, `
                (function() {
                    var MAX_LEN = 4000;
                    function truncate(text) {
                        text = (text || '').trim();
                        if (!text) return null;
                        return text.length > MAX_LEN ? text.substring(0, MAX_LEN) + '...' : text;
                    }

                    var selectors = [
                        '[data-role="assistant"]',
                        '[data-turn-role="assistant"]',
                        '.assistant-message',
                        '.ai-message',
                        '.response-markdown',
                        '.chat-response-content',
                        '.agent-response',
                        '.assistant-message .message-content',
                        '.chat-message-content',
                        '[class*="assistant"][class*="message"]',
                        '[class*="response"][class*="content"]',
                        '[class*="agent"][class*="message"]',
                    ];

                    for (var i = 0; i < selectors.length; i++) {
                        try {
                            var els = document.querySelectorAll(selectors[i]);
                            if (els.length > 0) {
                                var last = els[els.length - 1];
                                var text = truncate(last.innerText || last.textContent);
                                if (text && text.length > 10) return text;
                            }
                        } catch (e) { }
                    }

                    var turnSelectors = [
                        '[class*="turn"]',
                        '[class*="Turn"]',
                        '.chat-turn',
                        '.conversation-turn',
                        '.message-group',
                        '[class*="message-row"]',
                        '[class*="chat-row"]',
                    ];
                    for (var t = 0; t < turnSelectors.length; t++) {
                        try {
                            var turns = document.querySelectorAll(turnSelectors[t]);
                            if (turns.length > 1) {
                                for (var j = turns.length - 1; j >= 0; j--) {
                                    var turn = turns[j];
                                    var attrs = (turn.getAttribute('data-role') || '') +
                                                (turn.getAttribute('data-turn-role') || '') +
                                                (turn.className || '');
                                    var lower = attrs.toLowerCase();
                                    if (lower.indexOf('user') !== -1 || lower.indexOf('human') !== -1) continue;
                                    var text = truncate(turn.innerText || turn.textContent);
                                    if (text && text.length > 30) return text;
                                }
                            }
                        } catch (e) { }
                    }

                    var chatInput = document.querySelector('.cursor-text[contenteditable]');
                    if (chatInput) {
                        var container = chatInput;
                        for (var up = 0; up < 8 && container.parentElement; up++) {
                            container = container.parentElement;
                        }
                        var blocks = container.querySelectorAll('div, section, article');
                        var candidates = [];
                        for (var b = 0; b < blocks.length; b++) {
                            var block = blocks[b];
                            if (block.querySelector('.cursor-text[contenteditable]')) continue;
                            if (block.getAttribute('contenteditable')) continue;
                            var blockText = (block.innerText || '').trim();
                            if (blockText.length > 50 && block.children.length > 0) {
                                candidates.push({ el: block, len: blockText.length });
                            }
                        }
                        if (candidates.length > 0) {
                            var last = candidates[candidates.length - 1];
                            var text = truncate(last.el.innerText);
                            if (text && text.length > 30) return text;
                        }
                    }

                    return null;
                })()
            `, 1e4);
          const val = result && result.result ? result.result.value : null;
          return val || null;
        } catch (e) {
          this._addLog(`[Ralph] \u26A0 _getLastAgentResponse \uC5D0\uB7EC: ${e.message}`, "warn");
          return null;
        }
      }
      async checkResponseForToolQuota(targetWsUrl) {
        const wsUrl = targetWsUrl || this._lastAgentTargetWsUrl;
        if (!wsUrl)
          return null;
        try {
          const result = await this.evaluateOnTarget(wsUrl, `
                (function() {
                    var text = document.body.innerText || '';
                    var chunk = text.substring(Math.max(0, text.length - 8000));

                    var patterns = [
                        'RESOURCE_EXHAUSTED',
                        'exhausted your capacity',
                        'quota will reset'
                    ];

                    var hit = false;
                    for (var i = 0; i < patterns.length; i++) {
                        if (chunk.indexOf(patterns[i]) !== -1) {
                            hit = true;
                            break;
                        }
                    }

                    if (!hit) return JSON.stringify({ quotaHit: false });

                    var tsMatch = chunk.match(/quotaResetTimeStamp[^0-9]*(\\d{4}-\\d{2}-\\d{2}T[\\d:]+Z)/);
                    var delayMatch = chunk.match(/reset after\\s+([\\dhms.]+)/i);

                    return JSON.stringify({
                        quotaHit: true,
                        resetTimestamp: tsMatch ? tsMatch[1] : null,
                        resetDelay: delayMatch ? delayMatch[1] : null
                    });
                })()
            `, 1e4);
          const val = result && result.result ? result.result.value : "";
          if (!val)
            return null;
          let parsed;
          try {
            parsed = JSON.parse(val);
          } catch (e) {
            return null;
          }
          if (!parsed.quotaHit)
            return null;
          this._addLog(`[Ralph] \u{1F50D} \uC5D0\uC774\uC804\uD2B8 \uC751\uB2F5\uC5D0\uC11C \uB3C4\uAD6C \uCFFC\uD130 \uC5D0\uB7EC \uAC10\uC9C0 (RESOURCE_EXHAUSTED)`, "warn");
          let waitMs = 30 * 60 * 1e3;
          let refreshLabel = "\uC57D 30\uBD84 \uD6C4";
          if (parsed.resetTimestamp) {
            const resetDate = new Date(parsed.resetTimestamp);
            const now = /* @__PURE__ */ new Date();
            const diff = resetDate.getTime() - now.getTime();
            if (!isNaN(diff) && diff > 0) {
              waitMs = diff + 1e4;
              refreshLabel = parsed.resetTimestamp;
            } else if (!isNaN(diff) && diff <= 0) {
              waitMs = 60 * 1e3;
              refreshLabel = "\uB9AC\uC14B \uC2DC\uAC04 \uACBD\uACFC (1\uBD84 \uD6C4 \uC7AC\uC2DC\uB3C4)";
            }
          } else if (parsed.resetDelay) {
            let ms = 0;
            const h = parsed.resetDelay.match(/(\d+)h/);
            const m = parsed.resetDelay.match(/(\d+)m/);
            const s = parsed.resetDelay.match(/([\d.]+)s/);
            if (h)
              ms += parseInt(h[1]) * 36e5;
            if (m)
              ms += parseInt(m[1]) * 6e4;
            if (s)
              ms += parseFloat(s[1]) * 1e3;
            if (ms > 0) {
              waitMs = ms + 1e4;
              refreshLabel = parsed.resetDelay;
            }
          }
          return { quotaHit: true, waitMs, refreshLabel, wsUrl };
        } catch (e) {
          this._addLog(`[Ralph] \u26A0 \uB3C4\uAD6C \uCFFC\uD130 \uCCB4\uD06C \uC911 \uC5D0\uB7EC (\uBB34\uC2DC): ${e.message}`, "warn");
          return null;
        }
      }
    };
    module2.exports = { CdpClient };
  }
});

// src/ralph/TaskFileManager.js
var require_TaskFileManager = __commonJS({
  "src/ralph/TaskFileManager.js"(exports2, module2) {
    "use strict";
    var vscode2 = require("vscode");
    var fs2 = require("fs");
    var path2 = require("path");
    var TaskFileManager = class {
      /**
       * @param {Function} log - Logging function
       */
      constructor(log2) {
        this.log = log2;
        this.taskFilePath = null;
      }
      /**
       * Set the task file path
       * @param {string} filePath - Absolute path to the task file
       */
      setTaskFile(filePath) {
        this.taskFilePath = filePath;
        this.log(`[Ralph] Task file set: ${filePath}`);
      }
      /**
       * Get the current task file path
       * @returns {string|null}
       */
      getTaskFile() {
        return this.taskFilePath;
      }
      /**
       * Resolve task file path from workspace
       * @returns {string|null}
       */
      resolveFromWorkspace() {
        const workspaceFolders = vscode2.workspace.workspaceFolders;
        if (!workspaceFolders || workspaceFolders.length === 0) {
          return null;
        }
        const config = vscode2.workspace.getConfiguration("autoAntigravity");
        const taskFileName = config.get("ralphLoop.taskFile", "PRD.md");
        const resolved = path2.join(workspaceFolders[0].uri.fsPath, taskFileName);
        if (fs2.existsSync(resolved)) {
          this.taskFilePath = resolved;
          return resolved;
        }
        return null;
      }
      /**
       * Parse task file and return all tasks
       * @returns {Array<{line: number, text: string, completed: boolean, parallel: boolean}>}
       */
      parseTasks() {
        if (!this.taskFilePath || !fs2.existsSync(this.taskFilePath)) {
          this.log("[Ralph] Task file not found");
          return [];
        }
        const content = fs2.readFileSync(this.taskFilePath, "utf-8");
        const lines = content.split("\n");
        const tasks = [];
        const parallelTagRe = /^#parallel\s*/;
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i].trim();
          const uncheckedMatch = line.match(/^[-*]\s*\[\s*\]\s+(.+)$/);
          const checkedMatch = line.match(/^[-*]\s*\[[xX]\]\s+(.+)$/);
          if (uncheckedMatch) {
            const rawText = uncheckedMatch[1].trim();
            const isParallel = parallelTagRe.test(rawText);
            const cleanText = isParallel ? rawText.replace(parallelTagRe, "").trim() : rawText;
            tasks.push({
              line: i,
              text: cleanText,
              rawText,
              completed: false,
              parallel: isParallel
            });
          } else if (checkedMatch) {
            const rawText = checkedMatch[1].trim();
            const isParallel = parallelTagRe.test(rawText);
            const cleanText = isParallel ? rawText.replace(parallelTagRe, "").trim() : rawText;
            tasks.push({
              line: i,
              text: cleanText,
              rawText,
              completed: true,
              parallel: isParallel
            });
          }
        }
        return tasks;
      }
      /**
       * Get the next incomplete task
       * @returns {{line: number, text: string, completed: boolean, parallel: boolean}|null}
       */
      getNextTask() {
        const tasks = this.parseTasks();
        return tasks.find((t) => !t.completed) || null;
      }
      /**
       * Get the next task group — returns consecutive #parallel tasks as a group,
       * or a single non-parallel task wrapped in an array.
       * @returns {{tasks: Array<{line: number, text: string, completed: boolean, parallel: boolean}>, parallel: boolean}}
       */
      getNextTaskGroup() {
        const tasks = this.parseTasks();
        const firstIncomplete = tasks.find((t) => !t.completed);
        if (!firstIncomplete) {
          return { tasks: [], parallel: false };
        }
        if (!firstIncomplete.parallel) {
          return { tasks: [firstIncomplete], parallel: false };
        }
        const group = [];
        const startIdx = tasks.indexOf(firstIncomplete);
        for (let i = startIdx; i < tasks.length; i++) {
          if (!tasks[i].completed && tasks[i].parallel) {
            group.push(tasks[i]);
          } else {
            break;
          }
        }
        return { tasks: group, parallel: true };
      }
      /**
       * Mark a task as completed in the file
       * @param {number} lineNumber - Line number to mark as done
       */
      markTaskComplete(lineNumber) {
        if (!this.taskFilePath || !fs2.existsSync(this.taskFilePath))
          return;
        const content = fs2.readFileSync(this.taskFilePath, "utf-8");
        const lines = content.split("\n");
        if (lineNumber >= 0 && lineNumber < lines.length) {
          lines[lineNumber] = lines[lineNumber].replace(/\[\s*\]/, "[x]");
          fs2.writeFileSync(this.taskFilePath, lines.join("\n"), "utf-8");
          this.log(`[Ralph] Marked task complete at line ${lineNumber + 1}`);
        }
      }
      /**
       * Check if all tasks are completed
       * @returns {boolean}
       */
      allTasksCompleted() {
        const tasks = this.parseTasks();
        if (tasks.length === 0)
          return true;
        return tasks.every((t) => t.completed);
      }
      /**
       * Get progress summary
       * @returns {{total: number, completed: number, remaining: number}}
       */
      getProgress() {
        const tasks = this.parseTasks();
        const completed = tasks.filter((t) => t.completed).length;
        return {
          total: tasks.length,
          completed,
          remaining: tasks.length - completed
        };
      }
      /**
       * Get session label from task file content
       * 1) 첫 번째 `# 제목` 라인의 제목 텍스트 반환
       * 2) 없으면 첫 번째 미완료 `- [ ]` 작업 텍스트 반환
       * 3) 둘 다 없으면 빈 문자열 반환
       * @returns {string}
       */
      getSessionLabel() {
        if (!this.taskFilePath || !fs2.existsSync(this.taskFilePath)) {
          return "";
        }
        try {
          const content = fs2.readFileSync(this.taskFilePath, "utf-8");
          const lines = content.split("\n");
          for (const line of lines) {
            const headerMatch = line.trim().match(/^#\s+(.+)$/);
            if (headerMatch) {
              return headerMatch[1].trim();
            }
          }
          for (const line of lines) {
            const taskMatch = line.trim().match(/^[-*]\s*\[\s*\]\s+(.+)$/);
            if (taskMatch) {
              return taskMatch[1].trim();
            }
          }
        } catch (e) {
          this.log(`[Ralph] \u26A0 getSessionLabel \uC2E4\uD328: ${e.message}`);
        }
        return "";
      }
    };
    module2.exports = { TaskFileManager };
  }
});

// src/ralph/ProgressTracker.js
var require_ProgressTracker = __commonJS({
  "src/ralph/ProgressTracker.js"(exports2, module2) {
    "use strict";
    var vscode2 = require("vscode");
    var fs2 = require("fs");
    var path2 = require("path");
    var ProgressTracker = class {
      /**
       * @param {Function} log - Logging function
       */
      constructor(log2) {
        this.log = log2;
      }
      /**
       * Get the progress file path
       * @returns {string|null}
       */
      getProgressFilePath() {
        const workspaceFolders = vscode2.workspace.workspaceFolders;
        if (!workspaceFolders || workspaceFolders.length === 0)
          return null;
        const config = vscode2.workspace.getConfiguration("autoAntigravity");
        const progressFileName = config.get("ralphLoop.progressFile", "progress.txt");
        return path2.join(workspaceFolders[0].uri.fsPath, progressFileName);
      }
      /**
       * Append progress entry (append-only, never delete)
       * @param {number} iteration - Current iteration number
       * @param {string} taskText - The task that was worked on
       * @param {string} status - 'completed' | 'partial' | 'failed'
       * @param {string} [notes] - Additional notes
       */
      appendProgress(iteration, taskText, status, notes = "") {
        const filePath = this.getProgressFilePath();
        if (!filePath) {
          this.log("[Ralph] Cannot write progress \u2014 no workspace folder");
          return;
        }
        const timestamp = (/* @__PURE__ */ new Date()).toISOString();
        const separator = "\u2500".repeat(60);
        let entry = `
${separator}
`;
        entry += `Iteration: ${iteration}
`;
        entry += `Timestamp: ${timestamp}
`;
        entry += `Task: ${taskText}
`;
        entry += `Status: ${status}
`;
        if (notes) {
          entry += `Notes: ${notes}
`;
        }
        entry += `${separator}
`;
        try {
          fs2.appendFileSync(filePath, entry, "utf-8");
          this.log(`[Ralph] Progress appended \u2014 iteration ${iteration}, status: ${status}`);
        } catch (e) {
          this.log(`[Ralph] Failed to write progress: ${e.message}`);
        }
      }
      /**
       * Delete existing progress file (for fresh start from first task)
       * @returns {boolean} true if file was deleted
       */
      resetProgressFile() {
        const filePath = this.getProgressFilePath();
        if (!filePath)
          return false;
        if (fs2.existsSync(filePath)) {
          try {
            fs2.unlinkSync(filePath);
            this.log("[Ralph] \u{1F5D1} progress \uD30C\uC77C \uC0AD\uC81C \u2014 \uCCAB \uBC88\uC9F8 \uC791\uC5C5\uBD80\uD130 \uC2DC\uC791");
            return true;
          } catch (e) {
            this.log(`[Ralph] progress \uD30C\uC77C \uC0AD\uC81C \uC2E4\uD328: ${e.message}`);
            return false;
          }
        }
        return false;
      }
      /**
       * Initialize progress file with header
       */
      initializeProgressFile() {
        const filePath = this.getProgressFilePath();
        if (!filePath)
          return;
        if (!fs2.existsSync(filePath)) {
          const header = `# Ralph Loop Progress Log
# Generated by AutoAntigravity
# Started: ${(/* @__PURE__ */ new Date()).toISOString()}
`;
          fs2.writeFileSync(filePath, header, "utf-8");
          this.log("[Ralph] Created progress file");
        }
      }
      /**
       * Get the last recorded iteration number
       * @returns {number}
       */
      getLastIteration() {
        const filePath = this.getProgressFilePath();
        if (!filePath || !fs2.existsSync(filePath))
          return 0;
        const content = fs2.readFileSync(filePath, "utf-8");
        const matches = content.match(/Iteration:\s*(\d+)/g);
        if (!matches || matches.length === 0)
          return 0;
        const lastMatch = matches[matches.length - 1];
        const num = parseInt(lastMatch.replace("Iteration:", "").trim(), 10);
        return isNaN(num) ? 0 : num;
      }
    };
    module2.exports = { ProgressTracker };
  }
});

// src/ralph/GitManager.js
var require_GitManager = __commonJS({
  "src/ralph/GitManager.js"(exports2, module2) {
    "use strict";
    var cp = require("child_process");
    var path2 = require("path");
    var UNITY_DEFAULT_SPARSE_PATHS = [
      "Assets/Script",
      "Assets/Scripts",
      "ProjectSettings"
    ];
    var GitManager = class {
      /**
       * @param {Function} log - Logging function
       */
      constructor(log2) {
        this.log = log2;
        this._originalBranch = null;
        this._sessionName = null;
        this._sessionBranch = null;
        this._workBranch = null;
        this._workspaceRoot = null;
        this._isUnityCache = null;
      }
      /**
       * Execute a git command synchronously
       * @param {string[]} args - Git command arguments
       * @returns {string} stdout output trimmed
       * @throws {Error} if git command fails
       */
      _execGit(args) {
        const result = cp.spawnSync("git", args, {
          cwd: this._workspaceRoot,
          encoding: "utf8",
          timeout: 3e4,
          windowsHide: true
        });
        if (result.status !== 0) {
          const stderr = (result.stderr || "").trim();
          throw new Error(`git ${args.join(" ")} failed: ${stderr}`);
        }
        return (result.stdout || "").trim();
      }
      /**
       * Check if the workspace is a git repository
       * @returns {boolean}
       */
      isGitRepo() {
        try {
          this._execGit(["rev-parse", "--is-inside-work-tree"]);
          return true;
        } catch {
          return false;
        }
      }
      /**
       * Detect whether the current workspace is a Unity project.
       * A workspace is considered a Unity project if both 'Assets/' and
       * 'ProjectSettings/' directories exist at the workspace root.
       * The result is cached per session.
       *
       * @returns {boolean}
       */
      _isUnityProject() {
        if (this._isUnityCache !== null)
          return this._isUnityCache;
        if (!this._workspaceRoot)
          return false;
        const fs2 = require("fs");
        const assetsDir = path2.join(this._workspaceRoot, "Assets");
        const projSettingsDir = path2.join(this._workspaceRoot, "ProjectSettings");
        this._isUnityCache = fs2.existsSync(assetsDir) && fs2.existsSync(projSettingsDir);
        if (this._isUnityCache) {
          this.log("[Git] \u{1F3AE} Unity \uD504\uB85C\uC81D\uD2B8 \uAC10\uC9C0\uB428 \u2014 sparse-checkout\uC5D0 \uAE30\uBCF8 \uACBD\uB85C\uB97C \uC790\uB3D9 \uD3EC\uD568\uD569\uB2C8\uB2E4.");
        }
        return this._isUnityCache;
      }
      /**
       * Get the current branch name
       * @returns {string} current branch name
       */
      getCurrentBranch() {
        return this._execGit(["rev-parse", "--abbrev-ref", "HEAD"]);
      }
      /**
       * Check if working tree has uncommitted changes
       * @returns {boolean}
       */
      hasUncommittedChanges() {
        const status = this._execGit(["status", "--porcelain"]);
        return status.length > 0;
      }
      /**
       * Stage all changes and commit
       * @param {string} message - Commit message
       * @returns {boolean} true if committed, false if nothing to commit
       */
      commitAll(message) {
        try {
          this._execGit(["add", "-A"]);
          const status = this._execGit(["status", "--porcelain"]);
          if (!status) {
            this.log("[Git] \uCEE4\uBC0B\uD560 \uBCC0\uACBD\uC0AC\uD56D\uC774 \uC5C6\uC2B5\uB2C8\uB2E4.");
            return false;
          }
          this._execGit(["commit", "-m", message]);
          this.log(`[Git] \u2705 \uCEE4\uBC0B \uC644\uB8CC: ${message}`);
          return true;
        } catch (e) {
          this.log(`[Git] \u26A0 \uCEE4\uBC0B \uC2E4\uD328: ${e.message}`);
          return false;
        }
      }
      /**
       * Initialize session — record workspace root, original branch, and create a session branch.
       * The session branch serves as the integration branch for all task branches.
       * Flow: originalBranch(main) ← sessionBranch ← taskBranches
       *
       * @param {string} workspaceRoot - Workspace root path
       * @param {string} [sessionLabel=''] - Optional label to append to the session branch name
       * @returns {{ success: boolean, originalBranch?: string, sessionBranch?: string, error?: string }}
       */
      initSession(workspaceRoot, sessionLabel = "") {
        this._workspaceRoot = workspaceRoot;
        if (!this.isGitRepo()) {
          this.log("[Git] \u26A0 Git \uC800\uC7A5\uC18C\uAC00 \uC544\uB2D9\uB2C8\uB2E4 \u2014 \uBE0C\uB79C\uCE58 \uAD00\uB9AC\uB97C \uAC74\uB108\uB701\uB2C8\uB2E4.");
          return { success: false, error: "Not a git repository" };
        }
        try {
          this._originalBranch = this.getCurrentBranch();
          this.log(`[Git] \u{1F4CC} \uC6D0\uBCF8 \uBE0C\uB79C\uCE58 \uAE30\uB85D: ${this._originalBranch}`);
          if (this.hasUncommittedChanges()) {
            this.log("[Git] \u{1F4E6} \uBBF8\uCEE4\uBC0B \uBCC0\uACBD\uC0AC\uD56D\uC744 \uC2A4\uD0DC\uC2DC\uD569\uB2C8\uB2E4...");
            this._execGit(["stash", "push", "-m", `ralph-auto-stash-${Date.now()}`]);
            this.log("[Git] \u2705 \uC2A4\uD0DC\uC2DC \uC644\uB8CC");
          }
          const now = /* @__PURE__ */ new Date();
          const timestamp = now.getFullYear().toString() + String(now.getMonth() + 1).padStart(2, "0") + String(now.getDate()).padStart(2, "0") + "-" + String(now.getHours()).padStart(2, "0") + String(now.getMinutes()).padStart(2, "0") + String(now.getSeconds()).padStart(2, "0");
          const sanitized = sessionLabel ? this._sanitizeBranchName(sessionLabel) : "";
          this._sessionName = sanitized ? `session-${timestamp}-${sanitized}` : `session-${timestamp}`;
          this._sessionBranch = `ralph/${this._sessionName}/session`;
          this._execGit(["checkout", "-b", this._sessionBranch]);
          this.log(`[Git] \u{1F33F} \uC138\uC158 \uBE0C\uB79C\uCE58 \uC0DD\uC131: ${this._sessionBranch} (from ${this._originalBranch})`);
          return { success: true, originalBranch: this._originalBranch, sessionBranch: this._sessionBranch };
        } catch (e) {
          this.log(`[Git] \u274C \uC138\uC158 \uCD08\uAE30\uD654 \uC2E4\uD328: ${e.message}`);
          this._originalBranch = null;
          this._sessionName = null;
          this._sessionBranch = null;
          return { success: false, error: e.message };
        }
      }
      /**
       * Sanitize task text for use in a branch name
       * @param {string} text
       * @returns {string}
       */
      _sanitizeBranchName(text) {
        return text.replace(/[^a-zA-Z0-9가-힣\s-]/g, "").trim().replace(/\s+/g, "-").substring(0, 40).replace(/-+$/, "");
      }
      /**
       * Create and checkout a new branch for a specific task.
       * Task branches are created from the session branch (not from original/main).
       *
       * @param {string} taskText - Task description
       * @param {number} iteration - Iteration number
       * @returns {{ success: boolean, workBranch?: string, error?: string }}
       */
      startTaskBranch(taskText, iteration) {
        const baseBranch = this._sessionBranch || this._originalBranch;
        if (!baseBranch || !this._workspaceRoot) {
          return { success: false, error: "Session not initialized (call initSession first)" };
        }
        if (this._workBranch) {
          this.log(`[Git] \u26A0 \uC774\uC804 \uC791\uC5C5 \uBE0C\uB79C\uCE58(${this._workBranch})\uAC00 \uC544\uC9C1 \uD65C\uC131 \u2014 \uC790\uB3D9 \uC815\uB9AC\uD569\uB2C8\uB2E4.`);
          this.endTaskBranch(true);
        }
        try {
          const currentBranch = this.getCurrentBranch();
          if (currentBranch !== baseBranch) {
            this._execGit(["checkout", baseBranch]);
          }
          if (this.hasUncommittedChanges()) {
            this.log("[Git] \u{1F4E6} \uC138\uC158 \uBE0C\uB79C\uCE58\uC758 \uBBF8\uCEE4\uBC0B \uBCC0\uACBD\uC0AC\uD56D\uC744 \uC2A4\uD0DC\uC2DC\uD569\uB2C8\uB2E4...");
            this._execGit(["stash", "push", "-m", `ralph-auto-stash-${Date.now()}`]);
            this.log("[Git] \u2705 \uC2A4\uD0DC\uC2DC \uC644\uB8CC");
          }
          const sanitized = this._sanitizeBranchName(taskText);
          const prefix = this._sessionName ? `ralph/${this._sessionName}` : "ralph";
          const branchName = sanitized ? `${prefix}/task-${iteration}-${sanitized}` : `${prefix}/task-${iteration}`;
          this._workBranch = branchName;
          this._execGit(["checkout", "-b", this._workBranch]);
          this.log(`[Git] \u{1F33F} \uC791\uC5C5 \uBE0C\uB79C\uCE58 \uC0DD\uC131: ${this._workBranch} (from ${baseBranch})`);
          return { success: true, workBranch: this._workBranch };
        } catch (e) {
          this.log(`[Git] \u274C \uC791\uC5C5 \uBE0C\uB79C\uCE58 \uC0DD\uC131 \uC2E4\uD328: ${e.message}`);
          this._workBranch = null;
          return { success: false, error: e.message };
        }
      }
      /**
       * End the current task branch: commit remaining changes, merge back to session branch.
       * Task branches are merged into the session branch (not directly into original/main).
       *
       * @param {boolean} [autoDeleteBranch=true] - Whether to delete the branch after merge
       * @returns {{ success: boolean, merged: boolean, error?: string }}
       */
      endTaskBranch(autoDeleteBranch = true) {
        const mergeTo = this._sessionBranch || this._originalBranch;
        if (!mergeTo || !this._workBranch) {
          return { success: true, merged: false };
        }
        const workBranch = this._workBranch;
        try {
          if (this.hasUncommittedChanges()) {
            this.commitAll(`final`);
          }
          let hasWorkCommits = false;
          try {
            const log2 = this._execGit([
              "log",
              `${mergeTo}..${workBranch}`,
              "--oneline"
            ]);
            hasWorkCommits = log2.length > 0;
          } catch {
            hasWorkCommits = false;
          }
          if (!hasWorkCommits) {
            this.log("[Git] \u2139 \uC791\uC5C5 \uBE0C\uB79C\uCE58\uC5D0 \uCEE4\uBC0B\uC774 \uC5C6\uC2B5\uB2C8\uB2E4.");
            this._execGit(["checkout", mergeTo]);
            if (autoDeleteBranch) {
              try {
                this._execGit(["branch", "-d", workBranch]);
                this.log(`[Git] \u{1F5D1} \uBE48 \uC791\uC5C5 \uBE0C\uB79C\uCE58 \uC0AD\uC81C: ${workBranch}`);
              } catch {
              }
            }
            this._restoreStash();
            this._workBranch = null;
            return { success: true, merged: false };
          }
          this.log(`[Git] \u{1F500} ${workBranch} \u2192 ${mergeTo} \uBA38\uC9C0 \uC911...`);
          this._execGit(["checkout", mergeTo]);
          try {
            const iterMatch = workBranch.match(/\/task-(\d+(?:-\d+)?)/);
            const iterTag = iterMatch ? `#${iterMatch[1]}` : workBranch.split("/").pop();
            this._execGit([
              "merge",
              workBranch,
              "--no-ff",
              "-m",
              `merge: ${iterTag}`
            ]);
            this.log("[Git] \u2705 \uBA38\uC9C0 \uC644\uB8CC");
            if (autoDeleteBranch) {
              try {
                this._execGit(["branch", "-d", workBranch]);
                this.log(`[Git] \u{1F5D1} \uC791\uC5C5 \uBE0C\uB79C\uCE58 \uC0AD\uC81C: ${workBranch}`);
              } catch {
              }
            } else {
              this.log(`[Git] \u{1F4CC} \uC791\uC5C5 \uBE0C\uB79C\uCE58 \uC720\uC9C0: ${workBranch}`);
            }
            this._restoreStash();
            this._workBranch = null;
            return { success: true, merged: true };
          } catch (mergeErr) {
            this.log(`[Git] \u26A0 \uBA38\uC9C0 \uCDA9\uB3CC \uBC1C\uC0DD: ${mergeErr.message}`);
            this.log(`[Git] \u2139 \uC791\uC5C5 \uBE0C\uB79C\uCE58 '${workBranch}'\uB97C \uC720\uC9C0\uD569\uB2C8\uB2E4. \uC218\uB3D9\uC73C\uB85C \uD574\uACB0\uD574\uC8FC\uC138\uC694.`);
            try {
              this._execGit(["merge", "--abort"]);
            } catch {
            }
            this._restoreStash();
            this._workBranch = null;
            return { success: false, merged: false, error: `Merge conflict: ${mergeErr.message}` };
          }
        } catch (e) {
          this.log(`[Git] \u274C \uC791\uC5C5 \uBE0C\uB79C\uCE58 \uC885\uB8CC \uC911 \uC5D0\uB7EC: ${e.message}`);
          this._workBranch = null;
          return { success: false, merged: false, error: e.message };
        }
      }
      /**
       * Commit changes for the current task iteration
       * @param {number} iteration - Current iteration number
       * @param {string} taskText - Completed task description
       * @returns {boolean} true if committed
       */
      commitIteration(iteration, taskText) {
        if (!this._workBranch)
          return false;
        const message = `#${iteration} ${taskText}`;
        return this.commitAll(message);
      }
      /**
       * Push current HEAD to remote origin.
       * If push is rejected (remote has new commits), pull --rebase then retry.
       * @returns {{ success: boolean, error?: string }}
       */
      pushToRemote() {
        try {
          this._execGit(["push", "origin", "HEAD"]);
          this.log("[Git] \u{1F680} Push \uC131\uACF5: origin/HEAD");
          return { success: true };
        } catch (e) {
          if (e.message.includes("rejected") || e.message.includes("fetch first")) {
            this.log("[Git] \u2B07 \uB9AC\uBAA8\uD2B8\uC5D0 \uC0C8 \uCEE4\uBC0B \uAC10\uC9C0 \u2014 pull --rebase \uC2E4\uD589 \uC911...");
            try {
              this._execGit(["pull", "--rebase", "origin", "HEAD"]);
              this._execGit(["push", "origin", "HEAD"]);
              this.log("[Git] \u{1F680} Pull \uD6C4 Push \uC131\uACF5: origin/HEAD");
              return { success: true };
            } catch (retryErr) {
              this.log(`[Git] \u274C Pull \uD6C4 Push \uC2E4\uD328: ${retryErr.message}`);
              return { success: false, error: retryErr.message };
            }
          }
          this.log(`[Git] \u274C Push \uC2E4\uD328: ${e.message}`);
          return { success: false, error: e.message };
        }
      }
      /**
       * End the entire session:
       * 1. End active task branch (merge into session branch)
       * 2. Merge session branch into original branch (main)
       * Called on stop/all-tasks-completed.
       *
       * @param {{ autoDeleteBranch: boolean, autoPush: boolean }} [options]
       * @returns {{ success: boolean, merged: boolean, sessionMerged: boolean, error?: string }}
       */
      endSession(options = {}) {
        const { autoDeleteBranch = true, autoPush = false } = options;
        if (this._workBranch) {
          this.endTaskBranch(autoDeleteBranch);
        }
        if (this._sessionBranch && this._originalBranch) {
          const sessionBranch = this._sessionBranch;
          try {
            const currentBranch = this.getCurrentBranch();
            if (currentBranch !== sessionBranch) {
              this._execGit(["checkout", sessionBranch]);
            }
            if (this.hasUncommittedChanges()) {
              this.commitAll("session final");
            }
            let hasSessionCommits = false;
            try {
              const log2 = this._execGit([
                "log",
                `${this._originalBranch}..${sessionBranch}`,
                "--oneline"
              ]);
              hasSessionCommits = log2.length > 0;
            } catch {
              hasSessionCommits = false;
            }
            if (!hasSessionCommits) {
              this.log("[Git] \u2139 \uC138\uC158 \uBE0C\uB79C\uCE58\uC5D0 \uBA38\uC9C0\uD560 \uCEE4\uBC0B\uC774 \uC5C6\uC2B5\uB2C8\uB2E4.");
              this._execGit(["checkout", this._originalBranch]);
              this.log(`[Git] \u{1F4CC} \uC138\uC158 \uBE0C\uB79C\uCE58 \uC720\uC9C0: ${sessionBranch}`);
              this._restoreStash();
              this._originalBranch = null;
              this._sessionName = null;
              this._sessionBranch = null;
              this._workBranch = null;
              return { success: true, merged: false, sessionMerged: false };
            }
            this.log(`[Git] \u{1F500} ${sessionBranch} \u2192 ${this._originalBranch} \uBA38\uC9C0 \uC911...`);
            this._execGit(["checkout", this._originalBranch]);
            try {
              const sessionDesc = (this._sessionName || sessionBranch).replace(/^session-\d{8}-\d{6}-?/, "");
              const mergeMsg = sessionDesc ? `merge session: ${sessionDesc}` : `merge session`;
              this._execGit(["merge", sessionBranch, "--no-ff", "-m", mergeMsg]);
              this.log(`[Git] \u2705 \uC138\uC158 \uBE0C\uB79C\uCE58 \u2192 \uC6D0\uBCF8 \uBE0C\uB79C\uCE58 \uBA38\uC9C0 \uC644\uB8CC`);
              this.log(`[Git] \u{1F4CC} \uC138\uC158 \uBE0C\uB79C\uCE58 \uC720\uC9C0: ${sessionBranch}`);
              if (autoPush) {
                this.pushToRemote();
              }
              this._restoreStash();
              this._originalBranch = null;
              this._sessionName = null;
              this._sessionBranch = null;
              this._workBranch = null;
              return { success: true, merged: true, sessionMerged: true };
            } catch (mergeErr) {
              this.log(`[Git] \u26A0 \uC138\uC158 \uBA38\uC9C0 \uCDA9\uB3CC \uBC1C\uC0DD: ${mergeErr.message}`);
              this.log(`[Git] \u2139 \uC138\uC158 \uBE0C\uB79C\uCE58 '${sessionBranch}'\uB97C \uC720\uC9C0\uD569\uB2C8\uB2E4. \uC218\uB3D9\uC73C\uB85C \uD574\uACB0\uD574\uC8FC\uC138\uC694.`);
              try {
                this._execGit(["merge", "--abort"]);
              } catch {
              }
              this._restoreStash();
              this._originalBranch = null;
              this._sessionName = null;
              this._sessionBranch = null;
              this._workBranch = null;
              return { success: false, merged: false, sessionMerged: false, error: `Session merge conflict: ${mergeErr.message}` };
            }
          } catch (e) {
            this.log(`[Git] \u274C \uC138\uC158 \uC885\uB8CC \uC911 \uC5D0\uB7EC: ${e.message}`);
            this._originalBranch = null;
            this._sessionName = null;
            this._sessionBranch = null;
            this._workBranch = null;
            return { success: false, merged: false, sessionMerged: false, error: e.message };
          }
        }
        this._originalBranch = null;
        this._sessionName = null;
        this._sessionBranch = null;
        this._workBranch = null;
        return { success: true, merged: false, sessionMerged: false };
      }
      /**
       * Execute a git command in a specific directory (for worktree operations).
       * @param {string} cwd - Working directory
       * @param {string[]} args - Git command arguments
       * @returns {string} stdout output trimmed
       * @throws {Error} if git command fails
       */
      _execGitAt(cwd, args) {
        const result = cp.spawnSync("git", args, {
          cwd,
          encoding: "utf8",
          timeout: 3e4,
          windowsHide: true
        });
        if (result.status !== 0) {
          const stderr = (result.stderr || "").trim();
          throw new Error(`git ${args.join(" ")} failed: ${stderr}`);
        }
        return (result.stdout || "").trim();
      }
      // ─── Worktree 기반 병렬 작업 지원 ──────────────────────────────
      /**
       * Create a git worktree for parallel task execution.
       * Uses --no-checkout + sparse-checkout for fast creation on large repos.
       * Only checks out source code directories (configurable via settings).
       *
       * @param {string} taskText - Task description (used for branch name)
       * @param {number} taskIndex - Task index within the parallel group
       * @param {number} iteration - Current iteration number
       * @returns {{ success: boolean, worktreePath?: string, branchName?: string, error?: string }}
       */
      createWorktree(taskText, taskIndex, iteration) {
        if (!this._workspaceRoot) {
          return { success: false, error: "Workspace root not set" };
        }
        let baseBranch = this._sessionBranch || this._originalBranch;
        if (!baseBranch) {
          try {
            baseBranch = this.getCurrentBranch();
            this.log(`[Git] \u2139 \uC138\uC158/\uC6D0\uBCF8 \uBE0C\uB79C\uCE58 \uBBF8\uC124\uC815 \u2014 \uD604\uC7AC \uBE0C\uB79C\uCE58 \uC0AC\uC6A9: ${baseBranch}`);
          } catch (e) {
            return { success: false, error: "Cannot determine base branch: " + e.message };
          }
        }
        const sanitized = this._sanitizeBranchName(taskText);
        const prefix = this._sessionName ? `ralph/${this._sessionName}` : "ralph";
        const branchName = sanitized ? `${prefix}/parallel-${iteration}-${taskIndex}-${sanitized}` : `${prefix}/parallel-${iteration}-${taskIndex}`;
        const worktreeDir = path2.join(this._workspaceRoot, ".ralph-worktrees", ...branchName.split("/"));
        try {
          const fs2 = require("fs");
          const parentDir = path2.dirname(worktreeDir);
          if (!fs2.existsSync(parentDir)) {
            fs2.mkdirSync(parentDir, { recursive: true });
          }
          const vscode2 = require("vscode");
          const config = vscode2.workspace.getConfiguration("autoAntigravity");
          let sparsePaths = [...config.get("ralphLoop.sparseCheckoutPaths", [])];
          if (this._isUnityProject()) {
            const before = sparsePaths.length;
            for (const up of UNITY_DEFAULT_SPARSE_PATHS) {
              if (!sparsePaths.includes(up)) {
                sparsePaths.push(up);
              }
            }
            if (sparsePaths.length > before) {
              this.log(`[Git] \u{1F3AE} Unity \uAE30\uBCF8 \uACBD\uB85C \uCD94\uAC00\uB428: ${UNITY_DEFAULT_SPARSE_PATHS.join(", ")}`);
            }
          }
          if (sparsePaths.length > 0) {
            this._execGit(["worktree", "add", "--no-checkout", "-b", branchName, worktreeDir, baseBranch]);
            this.log(`[Git] \u{1F33F} \uC6CC\uD06C\uD2B8\uB9AC \uC0DD\uC131 (no-checkout): ${branchName} \u2192 ${worktreeDir}`);
            this._execGitAt(worktreeDir, ["sparse-checkout", "init", "--cone"]);
            this.log(`[Git] \u{1F4C2} sparse-checkout \uCD08\uAE30\uD654 (cone \uBAA8\uB4DC)`);
            const taskFile = config.get("ralphLoop.taskFile", "PRD.md");
            const allPaths = [.../* @__PURE__ */ new Set([...sparsePaths, taskFile])];
            this._execGitAt(worktreeDir, ["sparse-checkout", "set", ...allPaths]);
            this.log(`[Git] \u{1F4C2} sparse-checkout \uACBD\uB85C: ${allPaths.join(", ")}`);
          } else {
            this._execGit(["worktree", "add", "-b", branchName, worktreeDir, baseBranch]);
            this.log(`[Git] \u{1F33F} \uC6CC\uD06C\uD2B8\uB9AC \uC0DD\uC131 (full checkout): ${branchName} \u2192 ${worktreeDir}`);
          }
          return { success: true, worktreePath: worktreeDir, branchName };
        } catch (e) {
          this.log(`[Git] \u274C \uC6CC\uD06C\uD2B8\uB9AC \uC0DD\uC131 \uC2E4\uD328: ${e.message}`);
          try {
            this._execGit(["worktree", "remove", worktreeDir, "--force"]);
          } catch {
          }
          try {
            this._execGit(["branch", "-D", branchName]);
          } catch {
          }
          return { success: false, error: e.message };
        }
      }
      /**
       * Remove a git worktree and optionally delete the branch.
       *
       * @param {string} worktreePath - Path to the worktree directory
       * @param {string} [branchName] - Branch name to delete after removal
       * @param {boolean} [deleteBranch=true] - Whether to delete the branch
       */
      removeWorktree(worktreePath, branchName, deleteBranch = true) {
        try {
          this._execGit(["worktree", "remove", worktreePath, "--force"]);
          this.log(`[Git] \u{1F5D1} \uC6CC\uD06C\uD2B8\uB9AC \uC81C\uAC70: ${worktreePath}`);
        } catch (e) {
          this.log(`[Git] \u26A0 \uC6CC\uD06C\uD2B8\uB9AC \uC81C\uAC70 \uC2E4\uD328: ${e.message}`);
          const fs2 = require("fs");
          try {
            if (fs2.existsSync(worktreePath)) {
              fs2.rmSync(worktreePath, { recursive: true, force: true });
            }
            this._execGit(["worktree", "prune"]);
          } catch {
          }
        }
        if (deleteBranch && branchName) {
          try {
            this._execGit(["branch", "-D", branchName]);
            this.log(`[Git] \u{1F5D1} \uBE0C\uB79C\uCE58 \uC0AD\uC81C: ${branchName}`);
          } catch {
          }
        }
      }
      /**
       * Commit all changes in a specific worktree directory.
       *
       * @param {string} worktreePath - Path to the worktree
       * @param {string} message - Commit message
       * @returns {boolean} true if committed
       */
      commitWorktree(worktreePath, message) {
        try {
          const status = cp.spawnSync("git", ["status", "--porcelain"], {
            cwd: worktreePath,
            encoding: "utf8",
            timeout: 3e4,
            windowsHide: true
          });
          if (!status.stdout || !status.stdout.trim()) {
            this.log("[Git] \uC6CC\uD06C\uD2B8\uB9AC\uC5D0 \uCEE4\uBC0B\uD560 \uBCC0\uACBD\uC0AC\uD56D\uC774 \uC5C6\uC2B5\uB2C8\uB2E4.");
            return false;
          }
          const changedFiles = status.stdout.trim().split("\n").map((line) => line.substring(3).trim()).filter((f) => f.length > 0);
          if (changedFiles.length === 0) {
            this.log("[Git] \uC6CC\uD06C\uD2B8\uB9AC\uC5D0 \uCEE4\uBC0B\uD560 \uBCC0\uACBD\uC0AC\uD56D\uC774 \uC5C6\uC2B5\uB2C8\uB2E4.");
            return false;
          }
          const addResult = cp.spawnSync("git", ["add", "--", ...changedFiles], {
            cwd: worktreePath,
            encoding: "utf8",
            timeout: 3e4,
            windowsHide: true
          });
          if (addResult.status !== 0) {
            this.log(`[Git] \u26A0 \uC6CC\uD06C\uD2B8\uB9AC \uD30C\uC77C stage \uC2E4\uD328: ${(addResult.stderr || "").trim()}`);
            return false;
          }
          const commit = cp.spawnSync("git", ["commit", "-m", message], {
            cwd: worktreePath,
            encoding: "utf8",
            timeout: 3e4,
            windowsHide: true
          });
          if (commit.status !== 0) {
            this.log(`[Git] \u26A0 \uC6CC\uD06C\uD2B8\uB9AC \uCEE4\uBC0B \uC2E4\uD328: ${(commit.stderr || "").trim()}`);
            return false;
          }
          this.log(`[Git] \u2705 \uC6CC\uD06C\uD2B8\uB9AC \uCEE4\uBC0B \uC644\uB8CC: ${message}`);
          return true;
        } catch (e) {
          this.log(`[Git] \u26A0 \uC6CC\uD06C\uD2B8\uB9AC \uCEE4\uBC0B \uC5D0\uB7EC: ${e.message}`);
          return false;
        }
      }
      /**
       * Merge a worktree branch into the session branch (or original branch as fallback).
       * Attempts automatic conflict resolution if conflicts occur.
       *
       * Strategy: For conflicting files, use "theirs" (worktree branch) version,
       * since each parallel task was designed to work in isolation.
       *
       * @param {string} branchName - Branch name to merge
       * @param {boolean} [autoResolve=true] - Attempt automatic conflict resolution
       * @returns {{ success: boolean, merged: boolean, conflictsResolved: number, error?: string }}
       */
      mergeWorktreeBranch(branchName, autoResolve = true) {
        let mergeTo = this._sessionBranch || this._originalBranch;
        if (!mergeTo) {
          try {
            mergeTo = this.getCurrentBranch();
            this.log(`[Git] \u2139 \uC138\uC158/\uC6D0\uBCF8 \uBE0C\uB79C\uCE58 \uBBF8\uC124\uC815 \u2014 \uD604\uC7AC \uBE0C\uB79C\uCE58\uB85C \uBA38\uC9C0: ${mergeTo}`);
          } catch (e) {
            return { success: false, merged: false, conflictsResolved: 0, error: "Cannot determine merge target: " + e.message };
          }
        }
        try {
          const currentBranch = this.getCurrentBranch();
          if (currentBranch !== mergeTo) {
            this._execGit(["checkout", mergeTo]);
          }
          let hasCommits = false;
          try {
            const log2 = this._execGit(["log", `${mergeTo}..${branchName}`, "--oneline"]);
            hasCommits = log2.length > 0;
          } catch {
            hasCommits = false;
          }
          if (!hasCommits) {
            this.log(`[Git] \u2139 ${branchName}\uC5D0 \uBA38\uC9C0\uD560 \uCEE4\uBC0B\uC774 \uC5C6\uC2B5\uB2C8\uB2E4.`);
            return { success: true, merged: false, conflictsResolved: 0 };
          }
          try {
            this._execGit([
              "merge",
              branchName,
              "--no-ff",
              "-m",
              `merge ${branchName}`
            ]);
            this.log(`[Git] \u2705 ${branchName} \uBA38\uC9C0 \uC644\uB8CC (\uCDA9\uB3CC \uC5C6\uC74C)`);
            return { success: true, merged: true, conflictsResolved: 0 };
          } catch (mergeErr) {
            if (!autoResolve) {
              this.log(`[Git] \u26A0 \uBA38\uC9C0 \uCDA9\uB3CC \u2014 \uC790\uB3D9 \uD574\uACB0 \uBE44\uD65C\uC131\uD654\uB428`);
              try {
                this._execGit(["merge", "--abort"]);
              } catch {
              }
              return { success: false, merged: false, conflictsResolved: 0, error: mergeErr.message };
            }
            this.log(`[Git] \u26A0 \uBA38\uC9C0 \uCDA9\uB3CC \uAC10\uC9C0 \u2014 \uC790\uB3D9 \uD574\uACB0 \uC2DC\uB3C4 \uC911...`);
            return this._autoResolveConflicts(branchName);
          }
        } catch (e) {
          this.log(`[Git] \u274C \uBA38\uC9C0 \uC2E4\uD328: ${e.message}`);
          return { success: false, merged: false, conflictsResolved: 0, error: e.message };
        }
      }
      /**
       * Attempt to automatically resolve merge conflicts.
       * Strategy: Accept "theirs" (the branch being merged) for conflicting files,
       * since parallel tasks were designed to touch independent files.
       * If both sides modified the same file, prefer "theirs".
       *
       * @param {string} branchName - Branch being merged
       * @returns {{ success: boolean, merged: boolean, conflictsResolved: number, error?: string }}
       * @private
       */
      _autoResolveConflicts(branchName) {
        const fs2 = require("fs");
        let conflictsResolved = 0;
        try {
          const statusOutput = this._execGit(["status", "--porcelain"]);
          const conflictedFiles = statusOutput.split("\n").filter((line) => line.startsWith("UU") || line.startsWith("AA") || line.startsWith("DU") || line.startsWith("UD")).map((line) => line.substring(3).trim());
          if (conflictedFiles.length === 0) {
            this.log("[Git] \u2139 \uCDA9\uB3CC \uD30C\uC77C\uC774 \uC5C6\uC2B5\uB2C8\uB2E4 \u2014 \uBA38\uC9C0 \uACC4\uC18D");
            this._execGit(["commit", "--no-edit"]);
            return { success: true, merged: true, conflictsResolved: 0 };
          }
          this.log(`[Git] \u{1F527} \uCDA9\uB3CC \uD30C\uC77C ${conflictedFiles.length}\uAC1C \uC790\uB3D9 \uD574\uACB0 \uC2DC\uB3C4...`);
          for (const file of conflictedFiles) {
            try {
              const filePath = path2.join(this._workspaceRoot, file);
              if (!fs2.existsSync(filePath)) {
                try {
                  this._execGit(["checkout", "--theirs", "--", file]);
                  this._execGit(["add", file]);
                } catch {
                  this._execGit(["rm", "--force", file]);
                }
                conflictsResolved++;
                this.log(`[Git]   \u2705 ${file} \u2014 \uC0AD\uC81C \uCDA9\uB3CC \uD574\uACB0`);
                continue;
              }
              this._execGit(["checkout", "--theirs", "--", file]);
              this._execGit(["add", file]);
              conflictsResolved++;
              this.log(`[Git]   \u2705 ${file} \u2014 theirs \uC804\uB7B5\uC73C\uB85C \uD574\uACB0`);
            } catch (fileErr) {
              this.log(`[Git]   \u274C ${file} \uD574\uACB0 \uC2E4\uD328: ${fileErr.message}`);
              try {
                this._execGit(["merge", "--abort"]);
              } catch {
              }
              return {
                success: false,
                merged: false,
                conflictsResolved,
                error: `\uD30C\uC77C '${file}' \uCDA9\uB3CC \uD574\uACB0 \uC2E4\uD328: ${fileErr.message}`
              };
            }
          }
          this._execGit(["commit", "--no-edit"]);
          this.log(`[Git] \u2705 \uBA38\uC9C0 \uC644\uB8CC \u2014 ${conflictsResolved}\uAC1C \uCDA9\uB3CC \uC790\uB3D9 \uD574\uACB0`);
          return { success: true, merged: true, conflictsResolved };
        } catch (e) {
          this.log(`[Git] \u274C \uC790\uB3D9 \uCDA9\uB3CC \uD574\uACB0 \uC2E4\uD328: ${e.message}`);
          try {
            this._execGit(["merge", "--abort"]);
          } catch {
          }
          return { success: false, merged: false, conflictsResolved, error: e.message };
        }
      }
      /**
       * Clean up all ralph worktree directories.
       * Called during session cleanup.
       */
      cleanupWorktrees() {
        if (!this._workspaceRoot)
          return;
        const fs2 = require("fs");
        const worktreeDir = path2.join(this._workspaceRoot, ".ralph-worktrees");
        try {
          this._execGit(["worktree", "prune"]);
          if (fs2.existsSync(worktreeDir)) {
            fs2.rmSync(worktreeDir, { recursive: true, force: true });
            this.log("[Git] \u{1F5D1} \uC6CC\uD06C\uD2B8\uB9AC \uB514\uB809\uD1A0\uB9AC \uC815\uB9AC \uC644\uB8CC");
          }
        } catch (e) {
          this.log(`[Git] \u26A0 \uC6CC\uD06C\uD2B8\uB9AC \uC815\uB9AC \uC2E4\uD328: ${e.message}`);
        }
      }
      /**
       * Try to restore stashed changes on the original branch
       */
      _restoreStash() {
        try {
          const stashList = this._execGit(["stash", "list"]);
          if (stashList.includes("ralph-auto-stash-")) {
            this._execGit(["stash", "pop"]);
            this.log("[Git] \u{1F4E6} \uC2A4\uD0DC\uC2DC\uB41C \uBCC0\uACBD\uC0AC\uD56D\uC744 \uBCF5\uC6D0\uD588\uC2B5\uB2C8\uB2E4.");
          }
        } catch (e) {
          this.log(`[Git] \u26A0 \uC2A4\uD0DC\uC2DC \uBCF5\uC6D0 \uC2E4\uD328: ${e.message}`);
        }
      }
      /**
       * Get a summary of uncommitted changes (staged + unstaged).
       * Used by code review to determine if there are any code changes to review.
       *
       * @returns {{ hasChanges: boolean, changedFiles: string[], diffStat: string }}
       */
      getUncommittedDiffSummary() {
        if (!this._workspaceRoot || !this.isGitRepo()) {
          return { hasChanges: false, changedFiles: [], diffStat: "" };
        }
        try {
          const status = this._execGit(["status", "--porcelain"]);
          if (!status || !status.trim()) {
            return { hasChanges: false, changedFiles: [], diffStat: "" };
          }
          const changedFiles = status.trim().split("\n").map((line) => line.substring(3).trim()).filter((f) => f.length > 0);
          let diffStat = "";
          try {
            diffStat = this._execGit(["diff", "--stat", "HEAD"]);
          } catch {
            try {
              diffStat = this._execGit(["diff", "--stat"]);
            } catch {
            }
          }
          return { hasChanges: changedFiles.length > 0, changedFiles, diffStat };
        } catch (e) {
          this.log(`[Git] \u26A0 diff \uC870\uD68C \uC2E4\uD328: ${e.message}`);
          return { hasChanges: false, changedFiles: [], diffStat: "" };
        }
      }
      /**
       * Get current session info for UI display
       * @returns {{ active: boolean, originalBranch?: string, workBranch?: string }}
       */
      getSessionInfo() {
        if (!this._originalBranch) {
          return { active: false };
        }
        return {
          active: true,
          originalBranch: this._originalBranch,
          sessionBranch: this._sessionBranch || null,
          workBranch: this._workBranch || null
        };
      }
    };
    module2.exports = { GitManager };
  }
});

// src/ralph/AgentSessionLock.js
var require_AgentSessionLock = __commonJS({
  "src/ralph/AgentSessionLock.js"(exports2, module2) {
    "use strict";
    var fs2 = require("fs");
    var path2 = require("path");
    var crypto = require("crypto");
    var vscode2 = require("vscode");
    var LOCK_FILENAME = ".agent-running";
    var AgentSessionLock = class {
      /**
       * @param {Function} log - Logging function
       */
      constructor(log2) {
        this.log = log2;
        this._sessionId = null;
      }
      /**
       * 워크스페이스 루트 경로 반환
       * @returns {string|null}
       */
      _getWorkspaceRoot() {
        const folders = vscode2.workspace.workspaceFolders;
        if (!folders || folders.length === 0)
          return null;
        return folders[0].uri.fsPath;
      }
      /**
       * 락 파일 경로 반환
       * @returns {string|null}
       */
      _getLockPath() {
        const root = this._getWorkspaceRoot();
        if (!root)
          return null;
        return path2.join(root, LOCK_FILENAME);
      }
      /**
       * 락 파일 생성 (Agent 실행 시작 시 호출)
       * @param {number} iteration - 현재 반복 번호
       * @param {string} taskText - 현재 작업 텍스트
       * @returns {{ success: boolean, error?: string }}
       */
      acquire(iteration, taskText) {
        const lockPath = this._getLockPath();
        if (!lockPath) {
          return { success: false, error: "\uC6CC\uD06C\uC2A4\uD398\uC774\uC2A4 \uD3F4\uB354 \uC5C6\uC74C" };
        }
        try {
          this._sessionId = crypto.randomUUID();
          const lockData = {
            sessionId: this._sessionId,
            pid: process.pid,
            startedAt: (/* @__PURE__ */ new Date()).toISOString(),
            iteration,
            task: taskText
          };
          fs2.writeFileSync(lockPath, JSON.stringify(lockData, null, 2), "utf-8");
          this.log(`[SessionLock] \u{1F512} \uB77D \uD30C\uC77C \uC0DD\uC131 \u2014 \uC138\uC158: ${this._sessionId.substring(0, 8)}..., \uBC18\uBCF5 ${iteration}`);
          return { success: true };
        } catch (e) {
          this.log(`[SessionLock] \u26A0 \uB77D \uD30C\uC77C \uC0DD\uC131 \uC2E4\uD328: ${e.message}`);
          return { success: false, error: e.message };
        }
      }
      /**
       * 락 파일 삭제 (Agent 실행 완료/중단 시 호출)
       * @returns {{ success: boolean, error?: string }}
       */
      release() {
        const lockPath = this._getLockPath();
        if (!lockPath) {
          return { success: false, error: "\uC6CC\uD06C\uC2A4\uD398\uC774\uC2A4 \uD3F4\uB354 \uC5C6\uC74C" };
        }
        try {
          if (fs2.existsSync(lockPath)) {
            fs2.unlinkSync(lockPath);
            this.log(`[SessionLock] \u{1F513} \uB77D \uD30C\uC77C \uC0AD\uC81C \u2014 \uC138\uC158: ${this._sessionId ? this._sessionId.substring(0, 8) + "..." : "N/A"}`);
          }
          this._sessionId = null;
          return { success: true };
        } catch (e) {
          this.log(`[SessionLock] \u26A0 \uB77D \uD30C\uC77C \uC0AD\uC81C \uC2E4\uD328: ${e.message}`);
          return { success: false, error: e.message };
        }
      }
      /**
       * 락 파일 정보 읽기
       * @returns {object|null} 락 파일 데이터 또는 null (파일 없음)
       */
      getInfo() {
        const lockPath = this._getLockPath();
        if (!lockPath)
          return null;
        try {
          if (!fs2.existsSync(lockPath))
            return null;
          const raw = fs2.readFileSync(lockPath, "utf-8");
          return JSON.parse(raw);
        } catch (e) {
          return null;
        }
      }
      /**
       * 락 파일의 유효성 검사 (PID가 살아있는지 확인)
       * @returns {{ exists: boolean, valid: boolean, info?: object }}
       */
      isValid() {
        const info = this.getInfo();
        if (!info) {
          return { exists: false, valid: false };
        }
        const pidAlive = this._isPidAlive(info.pid);
        return { exists: true, valid: pidAlive, info };
      }
      /**
       * 유효하지 않은(stale) 락 파일 강제 삭제
       * PID가 죽었거나 세션이 만료된 경우에만 삭제
       * @returns {{ cleaned: boolean, reason?: string }}
       */
      forceClean() {
        const validity = this.isValid();
        if (!validity.exists) {
          return { cleaned: false, reason: "\uB77D \uD30C\uC77C \uC5C6\uC74C" };
        }
        if (validity.valid) {
          return { cleaned: false, reason: `PID ${validity.info.pid}\uAC00 \uD65C\uC131 \uC0C1\uD0DC \u2014 \uC815\uC0C1 \uC2E4\uD589 \uC911` };
        }
        const lockPath = this._getLockPath();
        try {
          fs2.unlinkSync(lockPath);
          this.log(`[SessionLock] \u{1F9F9} stale \uB77D \uD30C\uC77C \uC815\uB9AC \u2014 \uC138\uC158: ${validity.info.sessionId.substring(0, 8)}..., PID: ${validity.info.pid} (\uC885\uB8CC\uB428), \uC2DC\uC791: ${validity.info.startedAt}`);
          return { cleaned: true, reason: `PID ${validity.info.pid} \uC885\uB8CC\uB428 \u2014 stale \uB77D \uD30C\uC77C \uC0AD\uC81C` };
        } catch (e) {
          return { cleaned: false, reason: `\uC0AD\uC81C \uC2E4\uD328: ${e.message}` };
        }
      }
      /**
       * 특정 PID가 살아있는지 확인
       * @param {number} pid
       * @returns {boolean}
       */
      _isPidAlive(pid) {
        try {
          process.kill(pid, 0);
          return true;
        } catch (e) {
          return e.code === "EPERM";
        }
      }
    };
    module2.exports = { AgentSessionLock, LOCK_FILENAME };
  }
});

// src/ralph/ParallelTaskRunner.js
var require_ParallelTaskRunner = __commonJS({
  "src/ralph/ParallelTaskRunner.js"(exports2, module2) {
    "use strict";
    var vscode2 = require("vscode");
    var path2 = require("path");
    var fs2 = require("fs");
    var COMPLETION_MARKER = "COMPLETED.marker";
    var ParallelTaskRunner = class {
      /**
       * @param {import('./ralphLoop').RalphLoopManager} ralphLoop - Reference to RalphLoopManager
       */
      constructor(ralphLoop) {
        this._loop = ralphLoop;
        this._log = ralphLoop._addLog.bind(ralphLoop);
      }
      /**
       * Run a group of parallel tasks.
       *
       * Flow:
       * 1. Create worktrees for each task
       * 2. Sequentially send prompts to the agent (one new conversation per task)
       * 3. Wait for ALL completion marker files (file-based polling)
       * 4. Commit each worktree & send task-complete callbacks
       * 5. Sequentially merge into original branch (with auto conflict resolution)
       * 6. Clean up worktrees (markers included)
       * 7. Mark all tasks complete
       *
       * @param {Array<{line: number, text: string, parallel: boolean}>} tasks
       * @param {number} iteration - Current iteration number
       * @returns {Promise<{success: boolean, completed: number, errors: string[]}>}
       */
      async runParallelGroup(tasks, iteration) {
        const gitManager = this._loop.gitManager;
        const taskManager = this._loop.taskManager;
        const config = vscode2.workspace.getConfiguration("autoAntigravity");
        const maxParallel = config.get("ralphLoop.maxParallelTasks", 3);
        const autoDeleteBranch = config.get("ralphLoop.autoDeleteBranch", true);
        const activeTasks = tasks.slice(0, maxParallel);
        if (tasks.length > maxParallel) {
          this._log(`[Parallel] \u26A0 \uBCD1\uB82C \uADF8\uB8F9 ${tasks.length}\uAC1C \uC911 ${maxParallel}\uAC1C\uB9CC \uC2E4\uD589 (\uCD5C\uB300 \uC81C\uD55C)`, "warn");
        }
        this._log(`[Parallel] \u2550\u2550\u2550 \uBCD1\uB82C \uADF8\uB8F9 \uC2DC\uC791: ${activeTasks.length}\uAC1C \uC791\uC5C5 \u2550\u2550\u2550`);
        for (let i = 0; i < activeTasks.length; i++) {
          this._log(`[Parallel]   ${i + 1}. ${activeTasks[i].text}`);
        }
        const worktreeInfos = [];
        const errors = [];
        let completed = 0;
        this._log("[Parallel] \u{1F4C1} Phase 1: \uC6CC\uD06C\uD2B8\uB9AC \uC0DD\uC131...");
        for (let i = 0; i < activeTasks.length; i++) {
          const task = activeTasks[i];
          const result = gitManager.createWorktree(task.text, i, iteration);
          if (result.success) {
            const markerPath = path2.join(result.worktreePath, COMPLETION_MARKER);
            worktreeInfos.push({
              task,
              worktreePath: result.worktreePath,
              branchName: result.branchName,
              index: i,
              markerPath
            });
          } else {
            errors.push(`\uC6CC\uD06C\uD2B8\uB9AC \uC0DD\uC131 \uC2E4\uD328 (${task.text}): ${result.error}`);
            this._log(`[Parallel] \u274C \uC6CC\uD06C\uD2B8\uB9AC \uC0DD\uC131 \uC2E4\uD328: ${task.text}`, "error");
          }
        }
        if (worktreeInfos.length === 0) {
          this._log("[Parallel] \u274C \uBAA8\uB4E0 \uC6CC\uD06C\uD2B8\uB9AC \uC0DD\uC131 \uC2E4\uD328 \u2014 \uBCD1\uB82C \uC2E4\uD589 \uC911\uB2E8", "error");
          return { success: false, completed: 0, errors };
        }
        this._cleanupMarkers(worktreeInfos);
        this._log("[Parallel] \u{1F4E4} Phase 2: \uC5D0\uC774\uC804\uD2B8\uC5D0 \uD504\uB86C\uD504\uD2B8 \uC804\uC1A1...");
        let sentCount = 0;
        for (const info of worktreeInfos) {
          const { LoopState } = require_ralphLoop();
          if (this._loop.state !== LoopState.RUNNING) {
            this._log("[Parallel] \u26A0 \uC815\uC9C0 \uC694\uCCAD \uAC10\uC9C0 \u2014 \uCD94\uAC00 \uD504\uB86C\uD504\uD2B8 \uC804\uC1A1 \uC911\uB2E8");
            break;
          }
          try {
            const prompt = this._buildParallelPrompt(info, iteration);
            this._log(`[Parallel] \u{1F4E4} \uC804\uC1A1 \uC911: ${info.task.text}`);
            await this._loop._sendToAgent(prompt);
            this._log(`[Parallel] \u2705 \uC804\uC1A1 \uC644\uB8CC: ${info.task.text}`);
            sentCount++;
            await new Promise((r) => setTimeout(r, 2e3));
          } catch (e) {
            errors.push(`\uD504\uB86C\uD504\uD2B8 \uC804\uC1A1 \uC2E4\uD328 (${info.task.text}): ${e.message}`);
            this._log(`[Parallel] \u274C \uC804\uC1A1 \uC2E4\uD328: ${info.task.text} \u2014 ${e.message}`, "error");
          }
        }
        if (sentCount === 0) {
          this._log("[Parallel] \u274C \uBAA8\uB4E0 \uD504\uB86C\uD504\uD2B8 \uC804\uC1A1 \uC2E4\uD328 \u2014 \uBCD1\uB82C \uC2E4\uD589 \uC911\uB2E8", "error");
          this._cleanupMarkers(worktreeInfos);
          this._cleanupWorktrees(worktreeInfos, autoDeleteBranch);
          return { success: false, completed: 0, errors };
        } else if (sentCount < worktreeInfos.length) {
          this._log(`[Parallel] \u26A0 \uC815\uC9C0\uB85C \uC778\uD574 ${sentCount}/${worktreeInfos.length}\uAC1C\uB9CC \uC804\uC1A1\uB428`);
        }
        const notifiedTasks = /* @__PURE__ */ new Set();
        this._log(`[Parallel] \u23F3 Phase 3: ${worktreeInfos.length}\uAC1C \uC644\uB8CC \uB9C8\uCEE4 \uB300\uAE30 (\uD30C\uC77C \uAE30\uBC18 \uD3F4\uB9C1)...`);
        try {
          const markerResults = await this._waitForAllCompletionMarkers(worktreeInfos, (info, imageFiles) => {
            if (!this._loop.onTaskCompleteCallback)
              return;
            try {
              const mainImages = this._loop._findImageByName(info.task.text);
              const allImages = [.../* @__PURE__ */ new Set([...imageFiles, ...mainImages])];
              const progress = this._loop.taskManager.getProgress();
              this._loop.onTaskCompleteCallback(info.task.text, iteration, progress, allImages);
              notifiedTasks.add(info.task.line);
              this._log(`[Parallel] \u{1F4E8} \uC989\uC2DC \uC804\uC1A1 \uC644\uB8CC: Worker ${info.index + 1} (\uC774\uBBF8\uC9C0 ${allImages.length}\uAC1C)`);
            } catch (cbErr) {
              this._log(`[Parallel] \u26A0 \uC989\uC2DC \uC804\uC1A1 \uCF5C\uBC31 \uC5D0\uB7EC: ${cbErr.message}`, "warn");
            }
          });
          for (const mr of markerResults) {
            if (mr.success) {
              completed++;
              this._log(`[Parallel] \u2705 \uC644\uB8CC \uAC10\uC9C0: Worker ${mr.index + 1} \u2014 ${mr.task.text}`);
            } else {
              errors.push(`\uB9C8\uCEE4 \uD0C0\uC784\uC544\uC6C3 (${mr.task.text})`);
              this._log(`[Parallel] \u26A0 \uB9C8\uCEE4 \uBBF8\uAC10\uC9C0: Worker ${mr.index + 1} \u2014 ${mr.task.text}`, "warn");
            }
          }
        } catch (e) {
          if (e.message === "QUOTA_REACHED" || e.message === "QUOTA_PAUSE_CANCELLED") {
            this._cleanupMarkers(worktreeInfos);
            throw e;
          }
          errors.push(`\uB9C8\uCEE4 \uB300\uAE30 \uC5D0\uB7EC: ${e.message}`);
          this._log(`[Parallel] \u274C \uB9C8\uCEE4 \uB300\uAE30 \uC2E4\uD328: ${e.message}`, "error");
        }
        this._log("[Parallel] \u{1F4BE} Phase 3.5: \uC6CC\uD06C\uD2B8\uB9AC \uCEE4\uBC0B...");
        for (const info of worktreeInfos) {
          try {
            const shortTask = info.task.text.length > 60 ? info.task.text.substring(0, 57) + "..." : info.task.text;
            gitManager.commitWorktree(info.worktreePath, `[Ralph #${iteration}] (parallel) ${shortTask}`);
            if (this._loop.onTaskCompleteCallback && !notifiedTasks.has(info.task.line)) {
              try {
                const newImages = this._loop._findImageByName(info.task.text);
                const progress = this._loop.taskManager.getProgress();
                this._loop.onTaskCompleteCallback(info.task.text, iteration, progress, newImages);
                this._log(`[Parallel] \u{1F4E8} Phase 3.5 \uC804\uC1A1: ${info.task.text.substring(0, 40)}...`);
              } catch (cbErr) {
                this._log(`[Parallel] \u26A0 onTaskCompleteCallback \uC5D0\uB7EC: ${cbErr.message}`, "warn");
              }
            } else if (notifiedTasks.has(info.task.line)) {
              this._log(`[Parallel] \u23ED Phase 3.5 \uC2A4\uD0B5 (\uC774\uBBF8 \uC804\uC1A1\uB428): ${info.task.text.substring(0, 40)}...`);
            }
          } catch (commitErr) {
            this._log(`[Parallel] \u26A0 \uCEE4\uBC0B \uC5D0\uB7EC (${info.task.text}): ${commitErr.message}`, "warn");
          }
        }
        this._log("[Parallel] \u{1F500} Phase 4: \uC6D0\uBCF8 \uBE0C\uB79C\uCE58\uC5D0 \uBA38\uC9C0...");
        let mergeErrors = 0;
        for (const info of worktreeInfos) {
          const mergeResult = gitManager.mergeWorktreeBranch(info.branchName, true);
          if (mergeResult.success && mergeResult.merged) {
            if (mergeResult.conflictsResolved > 0) {
              this._log(`[Parallel] \u2705 ${info.branchName} \uBA38\uC9C0 \uC644\uB8CC (${mergeResult.conflictsResolved}\uAC1C \uCDA9\uB3CC \uC790\uB3D9 \uD574\uACB0)`);
            } else {
              this._log(`[Parallel] \u2705 ${info.branchName} \uBA38\uC9C0 \uC644\uB8CC`);
            }
          } else if (!mergeResult.success) {
            mergeErrors++;
            errors.push(`\uBA38\uC9C0 \uC2E4\uD328 (${info.task.text}): ${mergeResult.error}`);
            this._log(`[Parallel] \u274C ${info.branchName} \uBA38\uC9C0 \uC2E4\uD328: ${mergeResult.error}`, "error");
          }
        }
        this._log("[Parallel] \u{1F9F9} Phase 5: \uC815\uB9AC...");
        for (const info of worktreeInfos) {
          taskManager.markTaskComplete(info.task.line);
        }
        this._cleanupMarkers(worktreeInfos);
        this._cleanupWorktrees(worktreeInfos, autoDeleteBranch);
        const summary = `[Parallel] \u2550\u2550\u2550 \uBCD1\uB82C \uADF8\uB8F9 \uC644\uB8CC: ${completed}/${activeTasks.length} \uC131\uACF5, ${errors.length} \uC5D0\uB7EC, ${mergeErrors} \uBA38\uC9C0 \uC2E4\uD328 \u2550\u2550\u2550`;
        this._log(summary);
        return {
          success: errors.length === 0,
          completed,
          errors
        };
      }
      /**
       * Build a prompt for a parallel task that instructs the agent to
       * work in the worktree directory and create a completion marker file.
       *
       * @param {{ task: object, worktreePath: string, branchName: string, index: number, markerPath: string }} info
       * @param {number} iteration
       * @returns {string}
       */
      _buildParallelPrompt(info, iteration) {
        const taskFilePath = this._loop.taskManager.getTaskFile();
        var prompt = "# Ralph Loop \u2014 Parallel Task (Iteration " + iteration + ", Worker " + (info.index + 1) + ")\n\n";
        prompt += "## Current Task\n" + info.task.text + "\n\n";
        prompt += "## IMPORTANT: Working Directory\n";
        prompt += "\uC774 \uC791\uC5C5\uC740 \uBCD1\uB82C \uC2E4\uD589 \uC911\uC785\uB2C8\uB2E4. **\uBC18\uB4DC\uC2DC \uC544\uB798 \uC6CC\uD06C\uD2B8\uB9AC \uB514\uB809\uD1A0\uB9AC\uC5D0\uC11C \uC791\uC5C5\uD558\uC138\uC694**:\n";
        prompt += "`" + info.worktreePath + "`\n\n";
        prompt += "\u26A0 \uBA54\uC778 \uC6CC\uD06C\uC2A4\uD398\uC774\uC2A4 \uB514\uB809\uD1A0\uB9AC\uAC00 \uC544\uB2CC \uC704 \uACBD\uB85C\uC5D0\uC11C\uB9CC \uD30C\uC77C\uC744 \uC0DD\uC131/\uC218\uC815\uD558\uC138\uC694.\n\n";
        prompt += "## Instructions\n";
        prompt += "1. Read the task file at `" + taskFilePath + "` for full context\n";
        prompt += "2. Work ONLY within the worktree directory: `" + info.worktreePath + "`\n";
        prompt += '3. Complete EXACTLY ONE task: "' + info.task.text + '"\n';
        prompt += "4. Do NOT modify the progress file \u2014 it is managed automatically\n";
        prompt += "5. When done, verify your changes work correctly\n";
        prompt += "6. **[\uD544\uC218] \uBAA8\uB4E0 \uC791\uC5C5\uC774 \uC644\uB8CC\uB41C \uD6C4 \uBC18\uB4DC\uC2DC \uC544\uB798 \uD30C\uC77C\uC744 \uC0DD\uC131\uD558\uC138\uC694** (\uC624\uCF00\uC2A4\uD2B8\uB808\uC774\uD130\uAC00 \uC644\uB8CC \uC5EC\uBD80\uB97C \uC774 \uD30C\uC77C\uB85C \uD310\uB2E8\uD569\uB2C8\uB2E4):\n";
        prompt += "   `" + info.markerPath + "`\n";
        prompt += "   \uD30C\uC77C \uB0B4\uC6A9\uC740 `DONE` \uD55C \uC904\uC774\uBA74 \uB429\uB2C8\uB2E4. write_to_file \uB3C4\uAD6C\uB97C \uC0AC\uC6A9\uD558\uC138\uC694.\n";
        return prompt;
      }
      /**
       * Wait for ALL completion marker files to appear in worktree directories.
       * Polls every POLL_INTERVAL_MS until all markers are found or timeout.
       *
       * @param {Array<{task: object, worktreePath: string, index: number, markerPath: string}>} worktreeInfos
       * @param {Function} [onMarkerDetected] - Optional callback invoked when a marker is detected.
       *   Called with (worktreeInfo, imageFiles) where imageFiles is an array of image file paths
       *   found in the worktree's ResultImages/ directory.
       * @returns {Promise<Array<{task: object, index: number, success: boolean}>>}
       */
      async _waitForAllCompletionMarkers(worktreeInfos, onMarkerDetected) {
        const MAX_WAIT_MS = 36e5;
        const POLL_INTERVAL_MS = 3e3;
        const INITIAL_WAIT_MS = 5e3;
        const IMAGE_EXTS = [".png", ".jpg", ".jpeg", ".webp", ".gif"];
        const delay = (ms) => new Promise((r) => setTimeout(r, ms));
        this._log(`[Parallel] \u23F3 \uC5D0\uC774\uC804\uD2B8 \uC2DC\uC791 \uB300\uAE30 (${INITIAL_WAIT_MS / 1e3}\uCD08)...`);
        await delay(INITIAL_WAIT_MS);
        const pending = new Set(worktreeInfos.map((_, i) => i));
        const results = worktreeInfos.map((info) => ({
          task: info.task,
          index: info.index,
          success: false
        }));
        let elapsed = INITIAL_WAIT_MS;
        let lastLogTime = 0;
        while (elapsed < MAX_WAIT_MS && pending.size > 0) {
          const { LoopState } = require_ralphLoop();
          if (this._loop.state !== LoopState.RUNNING) {
            this._log("[Parallel] \u26A0 \uB8E8\uD504 \uC0C1\uD0DC \uBCC0\uACBD \u2014 \uB9C8\uCEE4 \uB300\uAE30 \uCDE8\uC18C");
            return results;
          }
          for (const i of [...pending]) {
            const info = worktreeInfos[i];
            try {
              if (fs2.existsSync(info.markerPath)) {
                results[i].success = true;
                pending.delete(i);
                this._log(`[Parallel] \u{1F4C4} \uB9C8\uCEE4 \uAC10\uC9C0: Worker ${i + 1} (${info.task.text.substring(0, 40)}...) \u2014 ${Math.round(elapsed / 1e3)}\uCD08 \uACBD\uACFC`);
                if (typeof onMarkerDetected === "function") {
                  try {
                    const resultImagesDir = path2.join(info.worktreePath, "ResultImages");
                    const imageFiles = [];
                    if (fs2.existsSync(resultImagesDir)) {
                      const files = fs2.readdirSync(resultImagesDir);
                      for (const file of files) {
                        const ext = path2.extname(file).toLowerCase();
                        if (IMAGE_EXTS.includes(ext)) {
                          imageFiles.push(path2.join(resultImagesDir, file));
                        }
                      }
                    }
                    this._log(`[Parallel] \u{1F5BC} Worker ${i + 1} ResultImages/ \uC774\uBBF8\uC9C0 ${imageFiles.length}\uAC1C \uAC10\uC9C0`);
                    onMarkerDetected(info, imageFiles);
                  } catch (cbErr) {
                    this._log(`[Parallel] \u26A0 onMarkerDetected \uCF5C\uBC31 \uC5D0\uB7EC: ${cbErr.message}`, "warn");
                  }
                }
              }
            } catch (e) {
            }
          }
          if (pending.size === 0)
            break;
          if (elapsed - lastLogTime >= 3e4) {
            const doneCount = worktreeInfos.length - pending.size;
            this._log(`[Parallel] \u23F3 \uB9C8\uCEE4 \uB300\uAE30 \uC911: ${doneCount}/${worktreeInfos.length} \uC644\uB8CC, ${Math.round(elapsed / 1e3)}\uCD08 \uACBD\uACFC`);
            lastLogTime = elapsed;
          }
          await delay(POLL_INTERVAL_MS);
          elapsed += POLL_INTERVAL_MS;
        }
        if (pending.size > 0) {
          this._log(`[Parallel] \u26A0 \uB9C8\uCEE4 \uB300\uAE30 \uD0C0\uC784\uC544\uC6C3: ${pending.size}\uAC1C \uBBF8\uC644\uB8CC (${Math.round(elapsed / 1e3)}\uCD08 \uACBD\uACFC)`, "warn");
        } else {
          this._log(`[Parallel] \u2705 \uBAA8\uB4E0 \uB9C8\uCEE4 \uAC10\uC9C0 \uC644\uB8CC (${Math.round(elapsed / 1e3)}\uCD08 \uACBD\uACFC)`);
        }
        return results;
      }
      /**
       * Clean up completion marker files from all worktrees.
       * Called on: normal completion, error, loop interruption.
       *
       * @param {Array<{markerPath: string}>} worktreeInfos
       */
      _cleanupMarkers(worktreeInfos) {
        for (const info of worktreeInfos) {
          try {
            if (fs2.existsSync(info.markerPath)) {
              fs2.unlinkSync(info.markerPath);
            }
          } catch (e) {
          }
        }
      }
      /**
       * Clean up all worktree directories and branches.
       *
       * @param {Array<{worktreePath: string, branchName: string}>} worktreeInfos
       * @param {boolean} deleteBranches
       */
      _cleanupWorktrees(worktreeInfos, deleteBranches) {
        const gitManager = this._loop.gitManager;
        for (const info of worktreeInfos) {
          gitManager.removeWorktree(info.worktreePath, info.branchName, deleteBranches);
        }
        gitManager.cleanupWorktrees();
      }
    };
    module2.exports = { ParallelTaskRunner };
  }
});

// src/i18n.js
var require_i18n = __commonJS({
  "src/i18n.js"(exports2, module2) {
    "use strict";
    var vscode2 = require("vscode");
    var translations = {
      en: {
        // Telegram connection
        "tg.connected": "\u{1F916} AutoAntigravity Telegram Bot Connected",
        // Telegram commands descriptions
        "tg.cmd_help": "\u{1F4D6} List available commands",
        "tg.cmd_status": "\u{1F4CA} View current status & AI usage",
        "tg.cmd_start": "\u{1F680} Start Ralph Loop",
        "tg.cmd_stop": "\u23F9 Stop Ralph Loop",
        "tg.cmd_autoaccept": "\u26A1 Toggle AutoAccept ON/OFF",
        "tg.cmd_config": "\u2699\uFE0F View current settings",
        "tg.cmd_queue": "\u{1F4CB} View task queue",
        "tg.cmd_task": "\u{1F4DD} Task request (direct conversation)",
        "tg.cmd_prd": "\u{1F4CB} PRD creation request (write-prd workflow)",
        // Telegram usage hints
        "tg.prd_usage": "Usage: `/prd [task description]`\nExample: `/prd Add social login to login page`",
        "tg.task_usage": "Usage: `/task [task description]`\nExample: `/task Fix login page bug`",
        // Task result
        "tg.task_completed": "\u2705 *Task Completed*",
        "tg.task_label": "\u{1F4CC} *Task:*",
        "tg.iteration_label": "\u{1F504} *Iteration:*",
        "tg.iteration_suffix": "",
        "tg.progress_label": "\u{1F4CA} *Progress:*",
        // Session result
        "tg.session_completed": "\u{1F389} *Session Completed:*",
        "tg.unknown": "Unknown",
        "tg.task_results": "\u{1F4CB} *Task Results:*",
        "tg.total_iterations": "\u{1F504} *Total Iterations:*",
        "tg.total_iterations_suffix": "",
        // Help
        "tg.help_title": "\u{1F4D6} *AutoAntigravity Commands*",
        "tg.help_workflow_section": "\u{1F527} *Workflow Commands*",
        "tg.help_task_section": "\u{1F4A1} *Task Requests*",
        "tg.help_task_desc": "/task [content] \u2014 \u{1F4AC} Task request (direct conversation)",
        "tg.help_prd_desc": "/prd [content] \u2014 \u{1F4CB} PRD creation request (write-prd workflow)",
        "tg.help_general_msg": "\u{1F4A1} Send a message without a command for general AI conversation.",
        // Status
        "tg.status_title": "\u{1F4CA} *AutoAntigravity Status*",
        "tg.status_ralph": "\u{1F504} *Ralph Loop*:",
        "tg.status_progress": "\u{1F4CB} *Progress*:",
        "tg.status_remaining": "remaining:",
        "tg.status_iteration": "\u{1F501} *Iteration*:",
        "tg.status_autoaccept": "\u26A1 *AutoAccept*:",
        "tg.status_queue": "\u{1F4EC} *Task Queue*:",
        "tg.status_ai_usage": "\u{1F916} *AI Usage*",
        "tg.status_items": "items",
        // Loop control
        "tg.already_running": "\u26A0\uFE0F Ralph Loop is already running.",
        "tg.loop_started": "\u{1F680} Ralph Loop started",
        "tg.loop_start_failed": "\u274C Ralph Loop start failed:",
        "tg.loop_stopped": "\u23F9 Ralph Loop stopped",
        // Immediate execution
        "tg.executing_now": "\u{1F680} Executing now:",
        "tg.execute_failed": "\u274C Execution failed:",
        "tg.queued": "\u{1F4E5} Added to task queue",
        "tg.prd_executing": "\u{1F680} PRD creation executing now:",
        "tg.prd_execute_failed": "\u274C PRD execution failed:",
        "tg.prd_queued": "\u{1F4E5} Added to PRD task queue",
        "tg.sidebar_not_init": "\u274C Sidebar not initialized.",
        // Chat
        "tg.chat_processing": "\u{1F4AC} Processing conversation...",
        "tg.chat_extract_fail": "\u2705 Conversation processed (response extraction failed \u2014 check in IDE)",
        "tg.chat_failed": "\u274C Conversation processing failed:",
        "tg.chat_queued": "\u{1F4E5} Added to conversation queue",
        // Config
        "tg.config_title": "\u2699\uFE0F *Current Settings*",
        // Queue
        "tg.queue_empty": "\u{1F4CB} Task queue is empty.",
        "tg.queue_title": "\u{1F4CB} *Task Queue*",
        // Workflow
        "tg.workflow_executing": "\u{1F680} Running workflow:",
        "tg.workflow_failed": "\u274C Workflow execution failed:",
        "tg.workflow_queued": "\u{1F4E5} Added to task queue",
        // Media
        "tg.media_no_workspace": "\u274C No workspace is open.",
        "tg.media_download_all_fail": "\u274C All media file downloads failed.",
        "tg.media_executing": "\u{1F680} Executing with media",
        "tg.media_no_caption": "(no caption)",
        "tg.media_failed": "\u274C Media execution failed:",
        "tg.media_queued": "\u{1F4E5} Added to media task queue",
        "tg.media_attach_label": "Attached media:",
        "tg.media_analyze": "Please analyze the attached media files.",
        "tg.media_attach_task": "Media attached task",
        "tg.media_session_label": "media-attached-task",
        // Quota
        "tg.quota_resumed": "\u25B6\uFE0F Model quota has been renewed \u2014 Ralph Loop resuming.",
        "tg.quota_exhausted_title": "\u23F8\uFE0F *Model Quota Exhausted*",
        "tg.quota_exhausted_body": "Ralph Loop has been paused.",
        "tg.quota_exhausted_reset": "Quota reset:",
        "tg.quota_exhausted_resume": "Expected resume:",
        "tg.quota_exhausted_wait": "approx. %minutes min later",
        "tg.quota_exhausted_info": "\u2139\uFE0F Will auto-resume after reset time.",
        // Queue auto execution
        "tg.queue_auto_exec": "Auto-executing queue task:",
        "tg.queue_exec_failed": "\u274C Queue task send failed:",
        // Ralph Loop user-facing
        "ralph.quota_warn": "Ralph Loop: Model quota exhausted. Auto-resume in approx. %minutes min.",
        // Workflow default description
        "wf.default_desc": "\u{1F4C2} Workflow: %name",
        // Telegram: quota / model / summary commands
        "tg.cmd_quota": "\u{1F4C8} View AI model quota",
        "tg.cmd_model": "\u{1F916} View or switch AI model (/model [name])",
        "tg.cmd_summary": "\u{1F4CB} View auto-accepted actions log",
        "tg.model_current": "\u{1F916} *Current model:*",
        "tg.model_options": "\u{1F4CC} *To switch:* `/model sonnet`, `/model opus`, `/model gemini pro`, `/model flash`",
        "tg.model_invalid": '\u274C Unknown model "%name". Options: sonnet, opus, gemini pro, flash',
        "tg.model_busy": "\u23F3 A task is running \u2014 model switch refused. Try again when idle.",
        "tg.model_switching": "\u{1F504} Switching model to:",
        "tg.model_switched": "\u2705 *Model switched to:*",
        "tg.model_switch_failed": "\u274C Could not switch model to",
        "tg.summary_title": "\u{1F4CB} *Auto-Accepted Actions*",
        "tg.summary_count": "\u{1F4CA} *Actions this session:*",
        "tg.summary_empty": "\u2139\uFE0F No automated actions recorded in this session.",
        "tg.status_accepted": "\u2705 *Auto-accepted*:",
        "tg.status_left": "left",
        "tg.status_reset": "resets",
        "tg.status_ai_connecting": "\u26A0\uFE0F *AI Usage*: connecting to Antigravity local server...",
        "tg.unknown_command": "\u274C Unknown command: `/%cmd`. Use /help to list available commands.",
        "tg.audit_terminal": "Terminal command accepted",
        "ext.tg_already_connected": "AutoAntigravity: Telegram Bot is already connected \u{1F916}",
        "ext.tg_connected": "AutoAntigravity: Telegram Bot connected \u{1F680}",
        "ext.tg_connect_failed": "AutoAntigravity: Could not connect Telegram Bot \u2014 check TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID.",
        "ext.tg_disconnected": "AutoAntigravity: Telegram Bot disconnected.",
        // Log markers for onRalphLog filter — DO NOT TRANSLATE: Ralph log lines are hardcoded
        // Korean and the filter does a literal substring match.
        "tg.marker_task_completed": "\u2705 \uC791\uC5C5 \uC644\uB8CC",
        "tg.marker_all_tasks": "\u2705 \uBAA8\uB4E0 \uC791\uC5C5"
      },
      ko: {
        "tg.connected": "\u{1F916} AutoAntigravity \uD154\uB808\uADF8\uB7A8 \uBD07 \uC5F0\uACB0\uB428",
        "tg.cmd_help": "\u{1F4D6} \uC0AC\uC6A9 \uAC00\uB2A5\uD55C \uBA85\uB839\uC5B4 \uBAA9\uB85D",
        "tg.cmd_status": "\u{1F4CA} \uD604\uC7AC \uC0C1\uD0DC \uBC0F AI \uC0AC\uC6A9\uB7C9 \uC870\uD68C",
        "tg.cmd_start": "\u{1F680} Ralph Loop \uC2DC\uC791",
        "tg.cmd_stop": "\u23F9 Ralph Loop \uC815\uC9C0",
        "tg.cmd_autoaccept": "\u26A1 AutoAccept ON/OFF \uD1A0\uAE00",
        "tg.cmd_config": "\u2699\uFE0F \uD604\uC7AC \uC124\uC815\uAC12 \uC870\uD68C",
        "tg.cmd_queue": "\u{1F4CB} \uC791\uC5C5 \uD050 \uBAA9\uB85D \uC870\uD68C",
        "tg.cmd_task": "\u{1F4DD} \uC791\uC5C5 \uC694\uCCAD (\uB300\uD654\uB85C \uC9C1\uC811 \uC2E4\uD589)",
        "tg.cmd_prd": "\u{1F4CB} PRD \uC791\uC131 \uC694\uCCAD (write-prd \uC6CC\uD06C\uD50C\uB85C\uC6B0)",
        "tg.prd_usage": "\uC0AC\uC6A9\uBC95: `/prd [\uC791\uC5C5 \uB0B4\uC6A9]`\n\uC608: `/prd \uB85C\uADF8\uC778 \uD398\uC774\uC9C0\uC5D0 \uC18C\uC15C \uB85C\uADF8\uC778 \uCD94\uAC00`",
        "tg.task_usage": "\uC0AC\uC6A9\uBC95: `/task [\uC791\uC5C5 \uB0B4\uC6A9]`\n\uC608: `/task \uB85C\uADF8\uC778 \uD398\uC774\uC9C0 \uBC84\uADF8 \uC218\uC815`",
        "tg.task_completed": "\u2705 *\uC791\uC5C5 \uC644\uB8CC*",
        "tg.task_label": "\u{1F4CC} *\uC791\uC5C5:*",
        "tg.iteration_label": "\u{1F504} *\uBC18\uBCF5:*",
        "tg.iteration_suffix": "\uD68C\uCC28",
        "tg.progress_label": "\u{1F4CA} *\uC9C4\uD589\uB960:*",
        "tg.session_completed": "\u{1F389} *\uC138\uC158 \uC644\uB8CC:*",
        "tg.unknown": "\uC54C \uC218 \uC5C6\uC74C",
        "tg.task_results": "\u{1F4CB} *\uC791\uC5C5 \uACB0\uACFC:*",
        "tg.total_iterations": "\u{1F504} *\uCD1D \uBC18\uBCF5:*",
        "tg.total_iterations_suffix": "\uD68C",
        "tg.help_title": "\u{1F4D6} *AutoAntigravity \uBA85\uB839\uC5B4 \uBAA9\uB85D*",
        "tg.help_workflow_section": "\u{1F527} *\uC6CC\uD06C\uD50C\uB85C\uC6B0 \uBA85\uB839\uC5B4*",
        "tg.help_task_section": "\u{1F4A1} *\uC791\uC5C5 \uC694\uCCAD*",
        "tg.help_task_desc": "/task [\uB0B4\uC6A9] \u2014 \u{1F4AC} \uC791\uC5C5 \uC694\uCCAD (\uB300\uD654\uB85C \uC9C1\uC811 \uC804\uB2EC)",
        "tg.help_prd_desc": "/prd [\uB0B4\uC6A9] \u2014 \u{1F4CB} PRD \uC791\uC131 \uC694\uCCAD (write-prd \uC6CC\uD06C\uD50C\uB85C\uC6B0)",
        "tg.help_general_msg": "\u{1F4A1} \uBA85\uB839\uC5B4 \uC5C6\uC774 \uBA54\uC2DC\uC9C0\uB97C \uBCF4\uB0B4\uBA74 \uC77C\uBC18 AI \uB300\uD654\uB85C \uCC98\uB9AC\uB429\uB2C8\uB2E4.",
        "tg.status_title": "\u{1F4CA} *AutoAntigravity \uC0C1\uD0DC*",
        "tg.status_ralph": "\u{1F504} *Ralph Loop*:",
        "tg.status_progress": "\u{1F4CB} *\uC9C4\uD589*:",
        "tg.status_remaining": "\uB0A8\uC740:",
        "tg.status_iteration": "\u{1F501} *\uBC18\uBCF5*:",
        "tg.status_autoaccept": "\u26A1 *AutoAccept*:",
        "tg.status_queue": "\u{1F4EC} *\uC791\uC5C5 \uD050*:",
        "tg.status_ai_usage": "\u{1F916} *AI \uC0AC\uC6A9\uB7C9*",
        "tg.status_items": "\uAC1C",
        "tg.already_running": "\u26A0\uFE0F Ralph Loop\uAC00 \uC774\uBBF8 \uC2E4\uD589 \uC911\uC785\uB2C8\uB2E4.",
        "tg.loop_started": "\u{1F680} Ralph Loop \uC2DC\uC791\uB428",
        "tg.loop_start_failed": "\u274C Ralph Loop \uC2DC\uC791 \uC2E4\uD328:",
        "tg.loop_stopped": "\u23F9 Ralph Loop \uC815\uC9C0 \uC644\uB8CC",
        "tg.executing_now": "\u{1F680} \uC989\uC2DC \uC2E4\uD589 \uC911:",
        "tg.execute_failed": "\u274C \uC989\uC2DC \uC2E4\uD589 \uC2E4\uD328:",
        "tg.queued": "\u{1F4E5} \uC791\uC5C5 \uD050\uC5D0 \uCD94\uAC00\uB428",
        "tg.prd_executing": "\u{1F680} PRD \uC791\uC131 \uC989\uC2DC \uC2E4\uD589 \uC911:",
        "tg.prd_execute_failed": "\u274C PRD \uC989\uC2DC \uC2E4\uD589 \uC2E4\uD328:",
        "tg.prd_queued": "\u{1F4E5} PRD \uC791\uC5C5 \uD050\uC5D0 \uCD94\uAC00\uB428",
        "tg.sidebar_not_init": "\u274C \uC0AC\uC774\uB4DC\uBC14\uAC00 \uCD08\uAE30\uD654\uB418\uC9C0 \uC54A\uC558\uC2B5\uB2C8\uB2E4.",
        "tg.chat_processing": "\u{1F4AC} \uB300\uD654 \uCC98\uB9AC \uC911...",
        "tg.chat_extract_fail": "\u2705 \uB300\uD654 \uCC98\uB9AC \uC644\uB8CC (\uC751\uB2F5 \uCD94\uCD9C \uC2E4\uD328 \u2014 VS Code\uC5D0\uC11C \uD655\uC778\uD558\uC138\uC694)",
        "tg.chat_failed": "\u274C \uB300\uD654 \uCC98\uB9AC \uC2E4\uD328:",
        "tg.chat_queued": "\u{1F4E5} \uB300\uD654 \uD050\uC5D0 \uCD94\uAC00\uB428",
        "tg.config_title": "\u2699\uFE0F *\uD604\uC7AC \uC124\uC815*",
        "tg.queue_empty": "\u{1F4CB} \uC791\uC5C5 \uD050\uAC00 \uBE44\uC5B4\uC788\uC2B5\uB2C8\uB2E4.",
        "tg.queue_title": "\u{1F4CB} *\uC791\uC5C5 \uD050*",
        "tg.workflow_executing": "\u{1F680} \uC6CC\uD06C\uD50C\uB85C\uC6B0 \uC2E4\uD589 \uC911:",
        "tg.workflow_failed": "\u274C \uC6CC\uD06C\uD50C\uB85C\uC6B0 \uC2E4\uD589 \uC2E4\uD328:",
        "tg.workflow_queued": "\u{1F4E5} \uC791\uC5C5 \uD050\uC5D0 \uCD94\uAC00\uB428",
        "tg.media_no_workspace": "\u274C \uC6CC\uD06C\uC2A4\uD398\uC774\uC2A4\uAC00 \uC5F4\uB824\uC788\uC9C0 \uC54A\uC2B5\uB2C8\uB2E4.",
        "tg.media_download_all_fail": "\u274C \uBBF8\uB514\uC5B4 \uD30C\uC77C \uB2E4\uC6B4\uB85C\uB4DC\uC5D0 \uBAA8\uB450 \uC2E4\uD328\uD588\uC2B5\uB2C8\uB2E4.",
        "tg.media_executing": "\u{1F680} \uBBF8\uB514\uC5B4 \uD3EC\uD568 \uC989\uC2DC \uC2E4\uD589 \uC911",
        "tg.media_no_caption": "(\uCEA1\uC158 \uC5C6\uC74C)",
        "tg.media_failed": "\u274C \uBBF8\uB514\uC5B4 \uC2E4\uD589 \uC2E4\uD328:",
        "tg.media_queued": "\u{1F4E5} \uBBF8\uB514\uC5B4 \uC791\uC5C5 \uD050\uC5D0 \uCD94\uAC00\uB428",
        "tg.media_attach_label": "\uCCA8\uBD80 \uBBF8\uB514\uC5B4:",
        "tg.media_analyze": "\uCCA8\uBD80\uB41C \uBBF8\uB514\uC5B4 \uD30C\uC77C\uC744 \uBD84\uC11D\uD574\uC8FC\uC138\uC694.",
        "tg.media_attach_task": "\uBBF8\uB514\uC5B4 \uCCA8\uBD80 \uC791\uC5C5",
        "tg.media_session_label": "\uBBF8\uB514\uC5B4-\uCCA8\uBD80-\uC791\uC5C5",
        "tg.quota_resumed": "\u25B6\uFE0F \uBAA8\uB378 \uD560\uB2F9\uB7C9 \uAC31\uC2E0 \uC644\uB8CC \u2014 Ralph Loop \uC7AC\uAC1C\uB429\uB2C8\uB2E4.",
        "tg.quota_exhausted_title": "\u23F8\uFE0F *\uBAA8\uB378 \uD560\uB2F9\uB7C9 \uCD08\uACFC (Quota Exhausted)*",
        "tg.quota_exhausted_body": "Ralph Loop\uAC00 \uC77C\uC2DC\uC815\uC9C0\uB418\uC5C8\uC2B5\uB2C8\uB2E4.",
        "tg.quota_exhausted_reset": "\uD560\uB2F9\uB7C9 \uB9AC\uC14B:",
        "tg.quota_exhausted_resume": "\uC608\uC0C1 \uC7AC\uAC1C:",
        "tg.quota_exhausted_wait": "\uC57D %minutes\uBD84 \uD6C4",
        "tg.quota_exhausted_info": "\u2139\uFE0F \uB9AC\uC14B \uC2DC\uAC04\uC774 \uC9C0\uB098\uBA74 \uC790\uB3D9\uC73C\uB85C \uC7AC\uAC1C\uB429\uB2C8\uB2E4.",
        "tg.queue_auto_exec": "\uD050 \uC791\uC5C5 \uC790\uB3D9 \uC2E4\uD589:",
        "tg.queue_exec_failed": "\u274C \uD050 \uC791\uC5C5 \uC804\uC1A1 \uC2E4\uD328:",
        "ralph.quota_warn": "Ralph Loop: \uBAA8\uB378 \uD560\uB2F9\uB7C9 \uCD08\uACFC. \uC57D %minutes\uBD84 \uD6C4 \uC790\uB3D9 \uC7AC\uAC1C\uB429\uB2C8\uB2E4.",
        "wf.default_desc": "\u{1F4C2} \uC6CC\uD06C\uD50C\uB85C\uC6B0: %name",
        "tg.cmd_quota": "\u{1F4C8} AI \uBAA8\uB378 \uD560\uB2F9\uB7C9 \uC870\uD68C",
        "tg.cmd_model": "\u{1F916} AI \uBAA8\uB378 \uC870\uD68C/\uC804\uD658 (/model [\uC774\uB984])",
        "tg.cmd_summary": "\u{1F4CB} \uC790\uB3D9 \uC2B9\uC778 \uAE30\uB85D \uC870\uD68C",
        "tg.model_current": "\u{1F916} *\uD604\uC7AC \uBAA8\uB378:*",
        "tg.model_options": "\u{1F4CC} *\uC804\uD658:* `/model sonnet`, `/model opus`, `/model gemini pro`, `/model flash`",
        "tg.model_invalid": '\u274C \uC54C \uC218 \uC5C6\uB294 \uBAA8\uB378 "%name". \uC635\uC158: sonnet, opus, gemini pro, flash',
        "tg.model_busy": "\u23F3 \uC791\uC5C5 \uC2E4\uD589 \uC911 \u2014 \uBAA8\uB378 \uC804\uD658\uC744 \uAC70\uBD80\uD588\uC2B5\uB2C8\uB2E4. \uC720\uD734 \uC0C1\uD0DC\uC5D0\uC11C \uB2E4\uC2DC \uC2DC\uB3C4\uD558\uC138\uC694.",
        "tg.model_switching": "\u{1F504} \uBAA8\uB378 \uC804\uD658 \uC911:",
        "tg.model_switched": "\u2705 *\uBAA8\uB378 \uC804\uD658 \uC644\uB8CC:*",
        "tg.model_switch_failed": "\u274C \uBAA8\uB378 \uC804\uD658 \uC2E4\uD328:",
        "tg.summary_title": "\u{1F4CB} *\uC790\uB3D9 \uC2B9\uC778 \uAE30\uB85D*",
        "tg.summary_count": "\u{1F4CA} *\uC138\uC158 \uB0B4 \uC2B9\uC778 \uD69F\uC218:*",
        "tg.summary_empty": "\u2139\uFE0F \uC774 \uC138\uC158\uC5D0\uC11C \uAE30\uB85D\uB41C \uC790\uB3D9 \uC2B9\uC778\uC774 \uC5C6\uC2B5\uB2C8\uB2E4.",
        "tg.status_accepted": "\u2705 *\uC790\uB3D9 \uC2B9\uC778*:",
        "tg.status_left": "\uB0A8\uC74C",
        "tg.status_reset": "\uB9AC\uC14B",
        "tg.status_ai_connecting": "\u26A0\uFE0F *AI \uC0AC\uC6A9\uB7C9*: Antigravity \uB85C\uCEEC \uC11C\uBC84 \uC5F0\uACB0 \uC911...",
        "tg.unknown_command": "\u274C \uC54C \uC218 \uC5C6\uB294 \uBA85\uB839\uC5B4: `/%cmd`. /help \uB85C \uBA85\uB839\uC5B4\uB97C \uD655\uC778\uD558\uC138\uC694.",
        "tg.audit_terminal": "\uD130\uBBF8\uB110 \uBA85\uB839 \uC2B9\uC778",
        "ext.tg_already_connected": "AutoAntigravity: \uD154\uB808\uADF8\uB7A8 \uBD07\uC774 \uC774\uBBF8 \uC5F0\uACB0\uB418\uC5B4 \uC788\uC2B5\uB2C8\uB2E4 \u{1F916}",
        "ext.tg_connected": "AutoAntigravity: \uD154\uB808\uADF8\uB7A8 \uBD07 \uC5F0\uACB0\uB428 \u{1F680}",
        "ext.tg_connect_failed": "AutoAntigravity: \uD154\uB808\uADF8\uB7A8 \uBD07 \uC5F0\uACB0 \uC2E4\uD328 \u2014 TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID \uB97C \uD655\uC778\uD558\uC138\uC694.",
        "ext.tg_disconnected": "AutoAntigravity: \uD154\uB808\uADF8\uB7A8 \uBD07 \uC5F0\uACB0 \uD574\uC81C\uB428.",
        "tg.marker_task_completed": "\u2705 \uC791\uC5C5 \uC644\uB8CC",
        "tg.marker_all_tasks": "\u2705 \uBAA8\uB4E0 \uC791\uC5C5"
      },
      ja: {
        "tg.connected": "\u{1F916} AutoAntigravity Telegram\u30DC\u30C3\u30C8\u63A5\u7D9A\u5B8C\u4E86",
        "tg.cmd_help": "\u{1F4D6} \u5229\u7528\u53EF\u80FD\u306A\u30B3\u30DE\u30F3\u30C9\u4E00\u89A7",
        "tg.cmd_status": "\u{1F4CA} \u73FE\u5728\u306E\u72B6\u614B\u3068AI\u4F7F\u7528\u91CF",
        "tg.cmd_start": "\u{1F680} Ralph Loop\u958B\u59CB",
        "tg.cmd_stop": "\u23F9 Ralph Loop\u505C\u6B62",
        "tg.cmd_autoaccept": "\u26A1 AutoAccept ON/OFF\u30C8\u30B0\u30EB",
        "tg.cmd_config": "\u2699\uFE0F \u73FE\u5728\u306E\u8A2D\u5B9A\u5024",
        "tg.cmd_queue": "\u{1F4CB} \u30BF\u30B9\u30AF\u30AD\u30E5\u30FC\u4E00\u89A7",
        "tg.cmd_task": "\u{1F4DD} \u30BF\u30B9\u30AF\u30EA\u30AF\u30A8\u30B9\u30C8\uFF08\u76F4\u63A5\u5B9F\u884C\uFF09",
        "tg.cmd_prd": "\u{1F4CB} PRD\u4F5C\u6210\u30EA\u30AF\u30A8\u30B9\u30C8",
        "tg.prd_usage": "\u4F7F\u3044\u65B9: `/prd [\u30BF\u30B9\u30AF\u5185\u5BB9]`\n\u4F8B: `/prd \u30ED\u30B0\u30A4\u30F3\u30DA\u30FC\u30B8\u306B\u30BD\u30FC\u30B7\u30E3\u30EB\u30ED\u30B0\u30A4\u30F3\u8FFD\u52A0`",
        "tg.task_usage": "\u4F7F\u3044\u65B9: `/task [\u30BF\u30B9\u30AF\u5185\u5BB9]`\n\u4F8B: `/task \u30ED\u30B0\u30A4\u30F3\u30DA\u30FC\u30B8\u306E\u30D0\u30B0\u4FEE\u6B63`",
        "tg.task_completed": "\u2705 *\u30BF\u30B9\u30AF\u5B8C\u4E86*",
        "tg.task_label": "\u{1F4CC} *\u30BF\u30B9\u30AF:*",
        "tg.iteration_label": "\u{1F504} *\u53CD\u5FA9:*",
        "tg.iteration_suffix": "\u56DE\u76EE",
        "tg.progress_label": "\u{1F4CA} *\u9032\u6357:*",
        "tg.session_completed": "\u{1F389} *\u30BB\u30C3\u30B7\u30E7\u30F3\u5B8C\u4E86:*",
        "tg.unknown": "\u4E0D\u660E",
        "tg.task_results": "\u{1F4CB} *\u30BF\u30B9\u30AF\u7D50\u679C:*",
        "tg.total_iterations": "\u{1F504} *\u5408\u8A08\u53CD\u5FA9:*",
        "tg.total_iterations_suffix": "\u56DE",
        "tg.help_title": "\u{1F4D6} *AutoAntigravity \u30B3\u30DE\u30F3\u30C9\u4E00\u89A7*",
        "tg.help_workflow_section": "\u{1F527} *\u30EF\u30FC\u30AF\u30D5\u30ED\u30FC\u30B3\u30DE\u30F3\u30C9*",
        "tg.help_task_section": "\u{1F4A1} *\u30BF\u30B9\u30AF\u30EA\u30AF\u30A8\u30B9\u30C8*",
        "tg.help_task_desc": "/task [\u5185\u5BB9] \u2014 \u{1F4AC} \u30BF\u30B9\u30AF\u30EA\u30AF\u30A8\u30B9\u30C8\uFF08\u76F4\u63A5\u5B9F\u884C\uFF09",
        "tg.help_prd_desc": "/prd [\u5185\u5BB9] \u2014 \u{1F4CB} PRD\u4F5C\u6210\u30EA\u30AF\u30A8\u30B9\u30C8",
        "tg.help_general_msg": "\u{1F4A1} \u30B3\u30DE\u30F3\u30C9\u306A\u3057\u3067\u30E1\u30C3\u30BB\u30FC\u30B8\u3092\u9001\u308B\u3068\u4E00\u822CAI\u4F1A\u8A71\u3068\u3057\u3066\u51E6\u7406\u3055\u308C\u307E\u3059\u3002",
        "tg.status_title": "\u{1F4CA} *AutoAntigravity \u30B9\u30C6\u30FC\u30BF\u30B9*",
        "tg.status_ralph": "\u{1F504} *Ralph Loop*:",
        "tg.status_progress": "\u{1F4CB} *\u9032\u6357*:",
        "tg.status_remaining": "\u6B8B\u308A:",
        "tg.status_iteration": "\u{1F501} *\u53CD\u5FA9*:",
        "tg.status_autoaccept": "\u26A1 *AutoAccept*:",
        "tg.status_queue": "\u{1F4EC} *\u30BF\u30B9\u30AF\u30AD\u30E5\u30FC*:",
        "tg.status_ai_usage": "\u{1F916} *AI\u4F7F\u7528\u91CF*",
        "tg.status_items": "\u4EF6",
        "tg.already_running": "\u26A0\uFE0F Ralph Loop\u306F\u65E2\u306B\u5B9F\u884C\u4E2D\u3067\u3059\u3002",
        "tg.loop_started": "\u{1F680} Ralph Loop\u958B\u59CB",
        "tg.loop_start_failed": "\u274C Ralph Loop\u958B\u59CB\u5931\u6557:",
        "tg.loop_stopped": "\u23F9 Ralph Loop\u505C\u6B62\u5B8C\u4E86",
        "tg.executing_now": "\u{1F680} \u5373\u6642\u5B9F\u884C\u4E2D:",
        "tg.execute_failed": "\u274C \u5373\u6642\u5B9F\u884C\u5931\u6557:",
        "tg.queued": "\u{1F4E5} \u30BF\u30B9\u30AF\u30AD\u30E5\u30FC\u306B\u8FFD\u52A0",
        "tg.prd_executing": "\u{1F680} PRD\u4F5C\u6210\u5373\u6642\u5B9F\u884C\u4E2D:",
        "tg.prd_execute_failed": "\u274C PRD\u5373\u6642\u5B9F\u884C\u5931\u6557:",
        "tg.prd_queued": "\u{1F4E5} PRD\u30BF\u30B9\u30AF\u30AD\u30E5\u30FC\u306B\u8FFD\u52A0",
        "tg.sidebar_not_init": "\u274C \u30B5\u30A4\u30C9\u30D0\u30FC\u304C\u521D\u671F\u5316\u3055\u308C\u3066\u3044\u307E\u305B\u3093\u3002",
        "tg.chat_processing": "\u{1F4AC} \u4F1A\u8A71\u51E6\u7406\u4E2D...",
        "tg.chat_extract_fail": "\u2705 \u4F1A\u8A71\u51E6\u7406\u5B8C\u4E86\uFF08\u5FDC\u7B54\u62BD\u51FA\u5931\u6557 \u2014 IDE\u3067\u78BA\u8A8D\u3057\u3066\u304F\u3060\u3055\u3044\uFF09",
        "tg.chat_failed": "\u274C \u4F1A\u8A71\u51E6\u7406\u5931\u6557:",
        "tg.chat_queued": "\u{1F4E5} \u4F1A\u8A71\u30AD\u30E5\u30FC\u306B\u8FFD\u52A0",
        "tg.config_title": "\u2699\uFE0F *\u73FE\u5728\u306E\u8A2D\u5B9A*",
        "tg.queue_empty": "\u{1F4CB} \u30BF\u30B9\u30AF\u30AD\u30E5\u30FC\u306F\u7A7A\u3067\u3059\u3002",
        "tg.queue_title": "\u{1F4CB} *\u30BF\u30B9\u30AF\u30AD\u30E5\u30FC*",
        "tg.workflow_executing": "\u{1F680} \u30EF\u30FC\u30AF\u30D5\u30ED\u30FC\u5B9F\u884C\u4E2D:",
        "tg.workflow_failed": "\u274C \u30EF\u30FC\u30AF\u30D5\u30ED\u30FC\u5B9F\u884C\u5931\u6557:",
        "tg.workflow_queued": "\u{1F4E5} \u30BF\u30B9\u30AF\u30AD\u30E5\u30FC\u306B\u8FFD\u52A0",
        "tg.media_no_workspace": "\u274C \u30EF\u30FC\u30AF\u30B9\u30DA\u30FC\u30B9\u304C\u958B\u3044\u3066\u3044\u307E\u305B\u3093\u3002",
        "tg.media_download_all_fail": "\u274C \u3059\u3079\u3066\u306E\u30E1\u30C7\u30A3\u30A2\u30D5\u30A1\u30A4\u30EB\u306E\u30C0\u30A6\u30F3\u30ED\u30FC\u30C9\u306B\u5931\u6557\u3057\u307E\u3057\u305F\u3002",
        "tg.media_executing": "\u{1F680} \u30E1\u30C7\u30A3\u30A2\u4ED8\u304D\u5373\u6642\u5B9F\u884C\u4E2D",
        "tg.media_no_caption": "(\u30AD\u30E3\u30D7\u30B7\u30E7\u30F3\u306A\u3057)",
        "tg.media_failed": "\u274C \u30E1\u30C7\u30A3\u30A2\u5B9F\u884C\u5931\u6557:",
        "tg.media_queued": "\u{1F4E5} \u30E1\u30C7\u30A3\u30A2\u30BF\u30B9\u30AF\u30AD\u30E5\u30FC\u306B\u8FFD\u52A0",
        "tg.media_attach_label": "\u6DFB\u4ED8\u30E1\u30C7\u30A3\u30A2:",
        "tg.media_analyze": "\u6DFB\u4ED8\u3055\u308C\u305F\u30E1\u30C7\u30A3\u30A2\u30D5\u30A1\u30A4\u30EB\u3092\u5206\u6790\u3057\u3066\u304F\u3060\u3055\u3044\u3002",
        "tg.media_attach_task": "\u30E1\u30C7\u30A3\u30A2\u6DFB\u4ED8\u30BF\u30B9\u30AF",
        "tg.media_session_label": "media-attached-task",
        "tg.quota_resumed": "\u25B6\uFE0F \u30E2\u30C7\u30EB\u5272\u5F53\u91CF\u304C\u66F4\u65B0\u3055\u308C\u307E\u3057\u305F \u2014 Ralph Loop\u518D\u958B\u3057\u307E\u3059\u3002",
        "tg.quota_exhausted_title": "\u23F8\uFE0F *\u30E2\u30C7\u30EB\u5272\u5F53\u91CF\u8D85\u904E (Quota Exhausted)*",
        "tg.quota_exhausted_body": "Ralph Loop\u304C\u4E00\u6642\u505C\u6B62\u3057\u307E\u3057\u305F\u3002",
        "tg.quota_exhausted_reset": "\u5272\u5F53\u91CF\u30EA\u30BB\u30C3\u30C8:",
        "tg.quota_exhausted_resume": "\u518D\u958B\u4E88\u5B9A:",
        "tg.quota_exhausted_wait": "\u7D04%minutes\u5206\u5F8C",
        "tg.quota_exhausted_info": "\u2139\uFE0F \u30EA\u30BB\u30C3\u30C8\u6642\u9593\u5F8C\u306B\u81EA\u52D5\u3067\u518D\u958B\u3057\u307E\u3059\u3002",
        "tg.queue_auto_exec": "\u30AD\u30E5\u30FC\u30BF\u30B9\u30AF\u81EA\u52D5\u5B9F\u884C:",
        "tg.queue_exec_failed": "\u274C \u30AD\u30E5\u30FC\u30BF\u30B9\u30AF\u9001\u4FE1\u5931\u6557:",
        "ralph.quota_warn": "Ralph Loop: \u30E2\u30C7\u30EB\u5272\u5F53\u91CF\u8D85\u904E\u3002\u7D04%minutes\u5206\u5F8C\u306B\u81EA\u52D5\u518D\u958B\u3057\u307E\u3059\u3002",
        "wf.default_desc": "\u{1F4C2} \u30EF\u30FC\u30AF\u30D5\u30ED\u30FC: %name",
        // ログマーカー: Ralph のログは韓国語固定なので翻訳しない（文字列一致で検索）
        "tg.marker_task_completed": "\u2705 \uC791\uC5C5 \uC644\uB8CC",
        "tg.marker_all_tasks": "\u2705 \uBAA8\uB4E0 \uC791\uC5C5"
      },
      "zh-cn": {
        "tg.connected": "\u{1F916} AutoAntigravity Telegram \u673A\u5668\u4EBA\u5DF2\u8FDE\u63A5",
        "tg.cmd_help": "\u{1F4D6} \u53EF\u7528\u547D\u4EE4\u5217\u8868",
        "tg.cmd_status": "\u{1F4CA} \u67E5\u770B\u72B6\u6001\u548CAI\u7528\u91CF",
        "tg.cmd_start": "\u{1F680} \u542F\u52A8 Ralph Loop",
        "tg.cmd_stop": "\u23F9 \u505C\u6B62 Ralph Loop",
        "tg.cmd_autoaccept": "\u26A1 \u5207\u6362 AutoAccept",
        "tg.cmd_config": "\u2699\uFE0F \u67E5\u770B\u5F53\u524D\u8BBE\u7F6E",
        "tg.cmd_queue": "\u{1F4CB} \u67E5\u770B\u4EFB\u52A1\u961F\u5217",
        "tg.cmd_task": "\u{1F4DD} \u4EFB\u52A1\u8BF7\u6C42\uFF08\u76F4\u63A5\u6267\u884C\uFF09",
        "tg.cmd_prd": "\u{1F4CB} PRD \u521B\u5EFA\u8BF7\u6C42",
        "tg.prd_usage": "\u7528\u6CD5: `/prd [\u4EFB\u52A1\u63CF\u8FF0]`\n\u4F8B: `/prd \u5728\u767B\u5F55\u9875\u9762\u6DFB\u52A0\u793E\u4EA4\u767B\u5F55`",
        "tg.task_usage": "\u7528\u6CD5: `/task [\u4EFB\u52A1\u63CF\u8FF0]`\n\u4F8B: `/task \u4FEE\u590D\u767B\u5F55\u9875\u9762\u9519\u8BEF`",
        "tg.task_completed": "\u2705 *\u4EFB\u52A1\u5B8C\u6210*",
        "tg.task_label": "\u{1F4CC} *\u4EFB\u52A1:*",
        "tg.iteration_label": "\u{1F504} *\u8FED\u4EE3:*",
        "tg.iteration_suffix": "\u6B21",
        "tg.progress_label": "\u{1F4CA} *\u8FDB\u5EA6:*",
        "tg.session_completed": "\u{1F389} *\u4F1A\u8BDD\u5B8C\u6210:*",
        "tg.unknown": "\u672A\u77E5",
        "tg.task_results": "\u{1F4CB} *\u4EFB\u52A1\u7ED3\u679C:*",
        "tg.total_iterations": "\u{1F504} *\u603B\u8FED\u4EE3:*",
        "tg.total_iterations_suffix": "\u6B21",
        "tg.help_title": "\u{1F4D6} *AutoAntigravity \u547D\u4EE4\u5217\u8868*",
        "tg.help_workflow_section": "\u{1F527} *\u5DE5\u4F5C\u6D41\u547D\u4EE4*",
        "tg.help_task_section": "\u{1F4A1} *\u4EFB\u52A1\u8BF7\u6C42*",
        "tg.help_task_desc": "/task [\u5185\u5BB9] \u2014 \u{1F4AC} \u4EFB\u52A1\u8BF7\u6C42\uFF08\u76F4\u63A5\u6267\u884C\uFF09",
        "tg.help_prd_desc": "/prd [\u5185\u5BB9] \u2014 \u{1F4CB} PRD \u521B\u5EFA\u8BF7\u6C42",
        "tg.help_general_msg": "\u{1F4A1} \u76F4\u63A5\u53D1\u9001\u6D88\u606F\uFF08\u65E0\u547D\u4EE4\uFF09\u5C06\u4F5C\u4E3AAI\u5BF9\u8BDD\u5904\u7406\u3002",
        "tg.status_title": "\u{1F4CA} *AutoAntigravity \u72B6\u6001*",
        "tg.status_ralph": "\u{1F504} *Ralph Loop*:",
        "tg.status_progress": "\u{1F4CB} *\u8FDB\u5EA6*:",
        "tg.status_remaining": "\u5269\u4F59:",
        "tg.status_iteration": "\u{1F501} *\u8FED\u4EE3*:",
        "tg.status_autoaccept": "\u26A1 *AutoAccept*:",
        "tg.status_queue": "\u{1F4EC} *\u4EFB\u52A1\u961F\u5217*:",
        "tg.status_ai_usage": "\u{1F916} *AI \u7528\u91CF*",
        "tg.status_items": "\u4E2A",
        "tg.already_running": "\u26A0\uFE0F Ralph Loop \u5DF2\u5728\u8FD0\u884C\u4E2D\u3002",
        "tg.loop_started": "\u{1F680} Ralph Loop \u5DF2\u542F\u52A8",
        "tg.loop_start_failed": "\u274C Ralph Loop \u542F\u52A8\u5931\u8D25:",
        "tg.loop_stopped": "\u23F9 Ralph Loop \u5DF2\u505C\u6B62",
        "tg.executing_now": "\u{1F680} \u7ACB\u5373\u6267\u884C\u4E2D:",
        "tg.execute_failed": "\u274C \u6267\u884C\u5931\u8D25:",
        "tg.queued": "\u{1F4E5} \u5DF2\u6DFB\u52A0\u5230\u4EFB\u52A1\u961F\u5217",
        "tg.prd_executing": "\u{1F680} PRD \u521B\u5EFA\u6267\u884C\u4E2D:",
        "tg.prd_execute_failed": "\u274C PRD \u6267\u884C\u5931\u8D25:",
        "tg.prd_queued": "\u{1F4E5} \u5DF2\u6DFB\u52A0\u5230 PRD \u4EFB\u52A1\u961F\u5217",
        "tg.sidebar_not_init": "\u274C \u4FA7\u8FB9\u680F\u672A\u521D\u59CB\u5316\u3002",
        "tg.chat_processing": "\u{1F4AC} \u6B63\u5728\u5904\u7406\u5BF9\u8BDD...",
        "tg.chat_extract_fail": "\u2705 \u5BF9\u8BDD\u5904\u7406\u5B8C\u6210\uFF08\u54CD\u5E94\u63D0\u53D6\u5931\u8D25 \u2014 \u8BF7\u5728IDE\u4E2D\u67E5\u770B\uFF09",
        "tg.chat_failed": "\u274C \u5BF9\u8BDD\u5904\u7406\u5931\u8D25:",
        "tg.chat_queued": "\u{1F4E5} \u5DF2\u6DFB\u52A0\u5230\u5BF9\u8BDD\u961F\u5217",
        "tg.config_title": "\u2699\uFE0F *\u5F53\u524D\u8BBE\u7F6E*",
        "tg.queue_empty": "\u{1F4CB} \u4EFB\u52A1\u961F\u5217\u4E3A\u7A7A\u3002",
        "tg.queue_title": "\u{1F4CB} *\u4EFB\u52A1\u961F\u5217*",
        "tg.workflow_executing": "\u{1F680} \u5DE5\u4F5C\u6D41\u6267\u884C\u4E2D:",
        "tg.workflow_failed": "\u274C \u5DE5\u4F5C\u6D41\u6267\u884C\u5931\u8D25:",
        "tg.workflow_queued": "\u{1F4E5} \u5DF2\u6DFB\u52A0\u5230\u4EFB\u52A1\u961F\u5217",
        "tg.media_no_workspace": "\u274C \u672A\u6253\u5F00\u5DE5\u4F5C\u533A\u3002",
        "tg.media_download_all_fail": "\u274C \u6240\u6709\u5A92\u4F53\u6587\u4EF6\u4E0B\u8F7D\u5931\u8D25\u3002",
        "tg.media_executing": "\u{1F680} \u542B\u5A92\u4F53\u7ACB\u5373\u6267\u884C\u4E2D",
        "tg.media_no_caption": "(\u65E0\u6807\u9898)",
        "tg.media_failed": "\u274C \u5A92\u4F53\u6267\u884C\u5931\u8D25:",
        "tg.media_queued": "\u{1F4E5} \u5DF2\u6DFB\u52A0\u5230\u5A92\u4F53\u4EFB\u52A1\u961F\u5217",
        "tg.media_attach_label": "\u9644\u4EF6\u5A92\u4F53:",
        "tg.media_analyze": "\u8BF7\u5206\u6790\u9644\u4EF6\u4E2D\u7684\u5A92\u4F53\u6587\u4EF6\u3002",
        "tg.media_attach_task": "\u5A92\u4F53\u9644\u4EF6\u4EFB\u52A1",
        "tg.media_session_label": "media-attached-task",
        "tg.quota_resumed": "\u25B6\uFE0F \u6A21\u578B\u914D\u989D\u5DF2\u5237\u65B0 \u2014 Ralph Loop \u6062\u590D\u8FD0\u884C\u3002",
        "tg.quota_exhausted_title": "\u23F8\uFE0F *\u6A21\u578B\u914D\u989D\u8017\u5C3D*",
        "tg.quota_exhausted_body": "Ralph Loop \u5DF2\u6682\u505C\u3002",
        "tg.quota_exhausted_reset": "\u914D\u989D\u91CD\u7F6E:",
        "tg.quota_exhausted_resume": "\u9884\u8BA1\u6062\u590D:",
        "tg.quota_exhausted_wait": "\u7EA6 %minutes \u5206\u949F\u540E",
        "tg.quota_exhausted_info": "\u2139\uFE0F \u91CD\u7F6E\u65F6\u95F4\u540E\u5C06\u81EA\u52A8\u6062\u590D\u3002",
        "tg.queue_auto_exec": "\u961F\u5217\u4EFB\u52A1\u81EA\u52A8\u6267\u884C:",
        "tg.queue_exec_failed": "\u274C \u961F\u5217\u4EFB\u52A1\u53D1\u9001\u5931\u8D25:",
        "ralph.quota_warn": "Ralph Loop: \u6A21\u578B\u914D\u989D\u8017\u5C3D\u3002\u7EA6 %minutes \u5206\u949F\u540E\u81EA\u52A8\u6062\u590D\u3002",
        "wf.default_desc": "\u{1F4C2} \u5DE5\u4F5C\u6D41: %name",
        // 日志标记：Ralph 日志固定为韩文，按字符串匹配，请勿翻译
        "tg.marker_task_completed": "\u2705 \uC791\uC5C5 \uC644\uB8CC",
        "tg.marker_all_tasks": "\u2705 \uBAA8\uB4E0 \uC791\uC5C5"
      },
      es: {
        // Conexión de Telegram
        "tg.connected": "\u{1F916} Bot de Telegram de AutoAntigravity conectado",
        // Descripciones de comandos
        "tg.cmd_help": "\u{1F4D6} Listar comandos disponibles",
        "tg.cmd_status": "\u{1F4CA} Ver estado actual y uso de IA",
        "tg.cmd_start": "\u{1F680} Iniciar Ralph Loop",
        "tg.cmd_stop": "\u23F9 Detener Ralph Loop",
        "tg.cmd_autoaccept": "\u26A1 Activar/desactivar AutoAccept",
        "tg.cmd_config": "\u2699\uFE0F Ver configuraci\xF3n actual",
        "tg.cmd_queue": "\u{1F4CB} Ver cola de tareas",
        "tg.cmd_task": "\u{1F4DD} Solicitar tarea (conversaci\xF3n directa)",
        "tg.cmd_prd": "\u{1F4CB} Solicitar creaci\xF3n de PRD (workflow write-prd)",
        // Ayuda de uso
        "tg.prd_usage": "Uso: `/prd [descripci\xF3n de la tarea]`\nEjemplo: `/prd A\xF1adir inicio de sesi\xF3n social a la p\xE1gina de login`",
        "tg.task_usage": "Uso: `/task [descripci\xF3n de la tarea]`\nEjemplo: `/task Corregir el error de la p\xE1gina de login`",
        // Resultado de tarea
        "tg.task_completed": "\u2705 *Tarea completada*",
        "tg.task_label": "\u{1F4CC} *Tarea:*",
        "tg.iteration_label": "\u{1F504} *Iteraci\xF3n:*",
        "tg.iteration_suffix": "",
        "tg.progress_label": "\u{1F4CA} *Progreso:*",
        // Resultado de sesión
        "tg.session_completed": "\u{1F389} *Sesi\xF3n completada:*",
        "tg.unknown": "Desconocido",
        "tg.task_results": "\u{1F4CB} *Resultados de tareas:*",
        "tg.total_iterations": "\u{1F504} *Iteraciones totales:*",
        "tg.total_iterations_suffix": "",
        // Ayuda
        "tg.help_title": "\u{1F4D6} *Comandos de AutoAntigravity*",
        "tg.help_workflow_section": "\u{1F527} *Comandos de workflow*",
        "tg.help_task_section": "\u{1F4A1} *Solicitudes de tareas*",
        "tg.help_task_desc": "/task [contenido] \u2014 \u{1F4AC} Solicitar tarea (conversaci\xF3n directa)",
        "tg.help_prd_desc": "/prd [contenido] \u2014 \u{1F4CB} Solicitar creaci\xF3n de PRD (workflow write-prd)",
        "tg.help_general_msg": "\u{1F4A1} Env\xEDa un mensaje sin comando para conversar con la IA.",
        // Estado
        "tg.status_title": "\u{1F4CA} *Estado de AutoAntigravity*",
        "tg.status_ralph": "\u{1F504} *Ralph Loop*:",
        "tg.status_progress": "\u{1F4CB} *Progreso*:",
        "tg.status_remaining": "restantes:",
        "tg.status_iteration": "\u{1F501} *Iteraci\xF3n*:",
        "tg.status_autoaccept": "\u26A1 *AutoAccept*:",
        "tg.status_queue": "\u{1F4EC} *Cola de tareas*:",
        "tg.status_ai_usage": "\u{1F916} *Uso de IA*",
        "tg.status_items": " elementos",
        // Control del bucle
        "tg.already_running": "\u26A0\uFE0F Ralph Loop ya est\xE1 en ejecuci\xF3n.",
        "tg.loop_started": "\u{1F680} Ralph Loop iniciado",
        "tg.loop_start_failed": "\u274C No se pudo iniciar Ralph Loop:",
        "tg.loop_stopped": "\u23F9 Ralph Loop detenido",
        // Ejecución inmediata
        "tg.executing_now": "\u{1F680} Ejecutando ahora:",
        "tg.execute_failed": "\u274C Error de ejecuci\xF3n:",
        "tg.queued": "\u{1F4E5} A\xF1adido a la cola de tareas",
        "tg.prd_executing": "\u{1F680} Creando PRD ahora:",
        "tg.prd_execute_failed": "\u274C Error al ejecutar el PRD:",
        "tg.prd_queued": "\u{1F4E5} A\xF1adido a la cola de PRD",
        "tg.sidebar_not_init": "\u274C La barra lateral no est\xE1 inicializada.",
        // Conversación
        "tg.chat_processing": "\u{1F4AC} Procesando conversaci\xF3n...",
        "tg.chat_extract_fail": "\u2705 Conversaci\xF3n procesada (no se pudo extraer la respuesta \u2014 revisa el IDE)",
        "tg.chat_failed": "\u274C Error al procesar la conversaci\xF3n:",
        "tg.chat_queued": "\u{1F4E5} A\xF1adido a la cola de conversaci\xF3n",
        // Configuración
        "tg.config_title": "\u2699\uFE0F *Configuraci\xF3n actual*",
        // Cola
        "tg.queue_empty": "\u{1F4CB} La cola de tareas est\xE1 vac\xEDa.",
        "tg.queue_title": "\u{1F4CB} *Cola de tareas*",
        // Workflow
        "tg.workflow_executing": "\u{1F680} Ejecutando workflow:",
        "tg.workflow_failed": "\u274C Error al ejecutar el workflow:",
        "tg.workflow_queued": "\u{1F4E5} A\xF1adido a la cola de tareas",
        // Multimedia
        "tg.media_no_workspace": "\u274C No hay ning\xFAn espacio de trabajo abierto.",
        "tg.media_download_all_fail": "\u274C Fall\xF3 la descarga de todos los archivos multimedia.",
        "tg.media_executing": "\u{1F680} Ejecutando con multimedia",
        "tg.media_no_caption": "(sin descripci\xF3n)",
        "tg.media_failed": "\u274C Error al ejecutar con multimedia:",
        "tg.media_queued": "\u{1F4E5} A\xF1adido a la cola de tareas multimedia",
        "tg.media_attach_label": "Multimedia adjunta:",
        "tg.media_analyze": "Por favor, analiza los archivos multimedia adjuntos.",
        "tg.media_attach_task": "Tarea con multimedia adjunta",
        "tg.media_session_label": "tarea-con-multimedia",
        // Cuota
        "tg.quota_resumed": "\u25B6\uFE0F La cuota del modelo se ha renovado \u2014 Ralph Loop se reanuda.",
        "tg.quota_exhausted_title": "\u23F8\uFE0F *Cuota del modelo agotada*",
        "tg.quota_exhausted_body": "Ralph Loop se ha pausado.",
        "tg.quota_exhausted_reset": "Reinicio de cuota:",
        "tg.quota_exhausted_resume": "Reanudaci\xF3n prevista:",
        "tg.quota_exhausted_wait": "en aprox. %minutes min",
        "tg.quota_exhausted_info": "\u2139\uFE0F Se reanudar\xE1 autom\xE1ticamente tras el reinicio.",
        // Ejecución automática de la cola
        "tg.queue_auto_exec": "Ejecutando tarea de la cola autom\xE1ticamente:",
        "tg.queue_exec_failed": "\u274C Error al enviar la tarea de la cola:",
        // Ralph Loop
        "ralph.quota_warn": "Ralph Loop: cuota del modelo agotada. Reanudaci\xF3n autom\xE1tica en aprox. %minutes min.",
        // Descripción por defecto de workflow
        "wf.default_desc": "\u{1F4C2} Workflow: %name",
        // Comandos de cuota / modelo / resumen
        "tg.cmd_quota": "\u{1F4C8} Ver cuota de modelos de IA",
        "tg.cmd_model": "\u{1F916} Ver o cambiar el modelo de IA (/model [nombre])",
        "tg.cmd_summary": "\u{1F4CB} Ver registro de acciones auto-aceptadas",
        "tg.model_current": "\u{1F916} *Modelo actual:*",
        "tg.model_options": "\u{1F4CC} *Para cambiar:* `/model sonnet`, `/model opus`, `/model gemini pro`, `/model flash`",
        "tg.model_invalid": '\u274C Modelo desconocido "%name". Opciones: sonnet, opus, gemini pro, flash',
        "tg.model_busy": "\u23F3 Hay una tarea en ejecuci\xF3n \u2014 cambio de modelo rechazado. Int\xE9ntalo cuando est\xE9 inactivo.",
        "tg.model_switching": "\u{1F504} Cambiando modelo a:",
        "tg.model_switched": "\u2705 *Modelo cambiado a:*",
        "tg.model_switch_failed": "\u274C No se pudo cambiar el modelo a",
        "tg.summary_title": "\u{1F4CB} *Acciones auto-aceptadas*",
        "tg.summary_count": "\u{1F4CA} *Acciones en esta sesi\xF3n:*",
        "tg.summary_empty": "\u2139\uFE0F No se han registrado acciones autom\xE1ticas en esta sesi\xF3n.",
        "tg.status_accepted": "\u2705 *Auto-aceptadas*:",
        "tg.status_left": "disponible",
        "tg.status_reset": "reinicia",
        "tg.status_ai_connecting": "\u26A0\uFE0F *Uso de IA*: conectando con el servidor local de Antigravity...",
        "tg.unknown_command": "\u274C Comando no reconocido: `/%cmd`. Usa /help para ver los comandos disponibles.",
        "tg.audit_terminal": "Comando de terminal aprobado",
        "ext.tg_already_connected": "AutoAntigravity: el bot de Telegram ya est\xE1 conectado \u{1F916}",
        "ext.tg_connected": "AutoAntigravity: bot de Telegram conectado \u{1F680}",
        "ext.tg_connect_failed": "AutoAntigravity: no se pudo conectar el bot de Telegram \u2014 revisa TELEGRAM_BOT_TOKEN y TELEGRAM_CHAT_ID.",
        "ext.tg_disconnected": "AutoAntigravity: bot de Telegram desconectado.",
        // Marcadores de log (los logs de Ralph están en coreano; deben coincidir literalmente)
        "tg.marker_task_completed": "\u2705 \uC791\uC5C5 \uC644\uB8CC",
        "tg.marker_all_tasks": "\u2705 \uBAA8\uB4E0 \uC791\uC5C5"
      }
    };
    var _resolvedLang = null;
    function _getLang() {
      if (_resolvedLang)
        return _resolvedLang;
      const langId = vscode2.env.language || "en";
      if (translations[langId]) {
        _resolvedLang = langId;
        return langId;
      }
      const base = langId.split("-")[0];
      if (translations[base]) {
        _resolvedLang = base;
        return base;
      }
      const lower = langId.toLowerCase();
      if (translations[lower]) {
        _resolvedLang = lower;
        return lower;
      }
      _resolvedLang = "en";
      return "en";
    }
    function t(key, args) {
      const lang = _getLang();
      let str = translations[lang] && translations[lang][key] || translations.en && translations.en[key] || key;
      if (args) {
        for (const [k, v] of Object.entries(args)) {
          str = str.replace("%" + k, v);
        }
      }
      return str;
    }
    function resetLocale() {
      _resolvedLang = null;
    }
    module2.exports = { t, resetLocale, translations };
  }
});

// src/ralph/ralphLoop.js
var require_ralphLoop = __commonJS({
  "src/ralph/ralphLoop.js"(exports2, module2) {
    "use strict";
    var vscode2 = require("vscode");
    var { CdpClient } = require_CdpClient();
    var http2 = require("http");
    var path2 = require("path");
    var { TaskFileManager } = require_TaskFileManager();
    var { ProgressTracker } = require_ProgressTracker();
    var { GitManager } = require_GitManager();
    var { AgentSessionLock } = require_AgentSessionLock();
    var { ParallelTaskRunner } = require_ParallelTaskRunner();
    var { t } = require_i18n();
    var LoopState = {
      IDLE: "idle",
      RUNNING: "running",
      PAUSED: "paused",
      STOPPING: "stopping",
      QUOTA_PAUSED: "quota_paused"
    };
    var RalphLoopManager = class {
      /**
       * @param {Function} log - Logging function
       */
      constructor(log2) {
        this.log = log2;
        this.taskManager = new TaskFileManager(log2);
        this.progressTracker = new ProgressTracker(log2);
        this.gitManager = new GitManager(log2);
        this._sessionLock = new AgentSessionLock(log2);
        this._parallelRunner = null;
        this.state = LoopState.IDLE;
        this.cdpClient = new CdpClient((msg, level) => this._addLog(msg, level));
        this.currentIteration = 0;
        this.loopTimer = null;
        this.onStateChange = null;
        this.onLogCallback = null;
        this.onTaskCompleteCallback = null;
        this.onAllTasksCompleteCallback = null;
        this.onQuotaExhaustedCallback = null;
        this._logBuffer = [];
        this._maxLogLines = 100;
        this.lastError = null;
        this.consecutiveErrors = 0;
        this._prdChanges = [];
        this._maxPrdChanges = 50;
        this._connectionManager = null;
        this.cdpClient.setLastAgentTargetWsUrl(null);
        this._context = null;
        this._autoStartWatcher = null;
        this._autoStartDebounceTimer = null;
        this._pendingTaskQueue = [];
        this._forceNextAutoStart = false;
        this._quotaResumeTimer = null;
        this._codeReviewWatcherTimer = null;
        this._codeReviewWatcherLastBusy = false;
        this._codeReviewRunning = false;
        this._standaloneRunning = false;
      }
      /**
       * Set shared ConnectionManager from AutoAccept
       * @param {Object} connectionManager
       */
      setConnectionManager(connectionManager) {
        this._connectionManager = connectionManager;
      }
      /**
       * Get current loop state
       * @returns {string}
       */
      getState() {
        return this.state;
      }
      isBusy() {
        return this.state !== LoopState.IDLE || this._standaloneRunning || this._codeReviewRunning;
      }
      setStandaloneRunning(active) {
        this._standaloneRunning = active;
        this._notifyStateChange();
      }
      /**
       * Get recent log lines for sidebar display
       * @param {number} [count=20] - Number of lines to return
       * @returns {Array<{time: string, msg: string, level: string}>}
       */
      getRecentLogs(count = 20) {
        return this._logBuffer.slice(-count);
      }
      /**
       * Add a log entry to the internal buffer and output channel
       * @param {string} msg - Message
       * @param {'info'|'warn'|'error'} [level='info']
       */
      _addLog(msg, level = "info") {
        const time = (/* @__PURE__ */ new Date()).toLocaleTimeString();
        this._logBuffer.push({ time, msg, level });
        if (this._logBuffer.length > this._maxLogLines) {
          this._logBuffer.shift();
        }
        this.log(msg);
        if (this.onLogCallback) {
          try {
            this.onLogCallback({ time, msg, level });
          } catch (e) {
          }
        }
        this._notifyStateChange();
      }
      /**
       * Set the ExtensionContext for workspaceState persistence
       * @param {vscode.ExtensionContext} context
       */
      setContext(context) {
        this._context = context;
      }
      /**
       * Restore task file from workspaceState (call on activation)
       */
      restoreTaskFile() {
        if (!this._context)
          return;
        const savedPath = this._context.workspaceState.get("autoAntigravity.lastTaskFilePath");
        if (savedPath) {
          const fs2 = require("fs");
          if (fs2.existsSync(savedPath)) {
            this.taskManager.setTaskFile(savedPath);
            this.log(`[Ralph] Restored task file: ${savedPath}`);
          } else {
            this.log(`[Ralph] Saved task file no longer exists: ${savedPath}`);
          }
        }
      }
      /**
       * Select task file via file picker
       */
      async selectTaskFile() {
        const workspaceFolders = vscode2.workspace.workspaceFolders;
        if (!workspaceFolders || workspaceFolders.length === 0) {
          vscode2.window.showErrorMessage("No workspace folder open. Open a folder first.");
          return;
        }
        const files = await vscode2.window.showOpenDialog({
          canSelectMany: false,
          canSelectFiles: true,
          canSelectFolders: false,
          defaultUri: workspaceFolders[0].uri,
          filters: {
            "Task Files": ["md", "txt"],
            "All Files": ["*"]
          },
          title: "Select Ralph Loop Task File"
        });
        if (files && files.length > 0) {
          const filePath = files[0].fsPath;
          this.taskManager.setTaskFile(filePath);
          if (this._context) {
            this._context.workspaceState.update("autoAntigravity.lastTaskFilePath", filePath);
          }
          const progress = this.taskManager.getProgress();
          const msg = `\u{1F4CB} Task file loaded: ${progress.total} tasks (${progress.completed} done, ${progress.remaining} remaining)`;
          vscode2.window.showInformationMessage(msg);
          this._addLog(`[Ralph] ${msg}`);
        }
      }
      /**
       * Start the Ralph Loop
       */
      async start() {
        if (this.state === LoopState.RUNNING || this.state === LoopState.QUOTA_PAUSED) {
          vscode2.window.showWarningMessage("Ralph Loop is already running.");
          return;
        }
        const workspaceFolders = vscode2.workspace.workspaceFolders;
        if (!workspaceFolders || workspaceFolders.length === 0) {
          vscode2.window.showErrorMessage("No workspace folder open.");
          this._addLog("[Ralph] \u274C \uC6CC\uD06C\uC2A4\uD398\uC774\uC2A4 \uD3F4\uB354\uAC00 \uC5F4\uB824\uC788\uC9C0 \uC54A\uC2B5\uB2C8\uB2E4.", "error");
          return;
        }
        if (!this.taskManager.getTaskFile()) {
          const resolved = this.taskManager.resolveFromWorkspace();
          if (!resolved) {
            const action = await vscode2.window.showErrorMessage(
              "No task file selected or found. Please select a task file.",
              "Select File"
            );
            if (action === "Select File") {
              await this.selectTaskFile();
            }
            if (!this.taskManager.getTaskFile()) {
              this._addLog("[Ralph] \u274C \uC791\uC5C5 \uD30C\uC77C\uC774 \uC120\uD0DD\uB418\uC9C0 \uC54A\uC558\uC2B5\uB2C8\uB2E4.", "error");
              return;
            }
          }
        }
        if (this.taskManager.allTasksCompleted()) {
          vscode2.window.showInformationMessage("\u{1F389} All tasks are already completed!");
          this._addLog("[Ralph] \u2705 \uBAA8\uB4E0 \uC791\uC5C5\uC774 \uC774\uBBF8 \uC644\uB8CC\uB418\uC5C8\uC2B5\uB2C8\uB2E4!");
          return;
        }
        const cdpPort2 = this._getCdpPort();
        const cdpOk = await this._pingPort(cdpPort2);
        if (!cdpOk) {
          const msg = `CDP \uD3EC\uD2B8 ${cdpPort2}\uC5D0 \uC5F0\uACB0\uD560 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4. Antigravity\uB97C --remote-debugging-port=${cdpPort2} \uC635\uC158\uACFC \uD568\uAED8 \uC2DC\uC791\uD574\uC57C \uD569\uB2C8\uB2E4.`;
          this._addLog(`[Ralph] \u274C ${msg}`, "error");
          vscode2.window.showErrorMessage(`Ralph Loop: ${msg}`);
          return;
        }
        const lockClean = this._sessionLock.forceClean();
        if (lockClean.cleaned) {
          this._addLog(`[Ralph] \u{1F9F9} \uC774\uC804 \uC138\uC158 \uC794\uC874 \uB77D \uD30C\uC77C \uC815\uB9AC: ${lockClean.reason}`, "warn");
        }
        const allTasks = this.taskManager.parseTasks();
        const isStartingFromFirst = allTasks.length > 0 && !allTasks[0].completed;
        if (isStartingFromFirst) {
          this.progressTracker.resetProgressFile();
        }
        this.state = LoopState.RUNNING;
        this._stopCodeReviewWatcher();
        this.consecutiveErrors = 0;
        this.lastError = null;
        this.progressTracker.initializeProgressFile();
        this.currentIteration = this.progressTracker.getLastIteration();
        const wsRootForGit = workspaceFolders[0].uri.fsPath;
        if (!this.gitManager._workspaceRoot) {
          this.gitManager._workspaceRoot = wsRootForGit;
        }
        const autoCommit = vscode2.workspace.getConfiguration("autoAntigravity").get("ralphLoop.autoCommit", true);
        if (autoCommit) {
          const existingSession = this.gitManager.getSessionInfo();
          if (existingSession.active) {
            this._addLog(`[Ralph] \u{1F4CC} \uAE30\uC874 \uC138\uC158 \uC0AC\uC6A9: ${existingSession.sessionBranch || existingSession.originalBranch}`);
          } else {
            const wsRoot = workspaceFolders[0].uri.fsPath;
            let sessionLabel = "";
            try {
              const fs2 = require("fs");
              const taskFilePath = this.taskManager.getTaskFile();
              if (taskFilePath && fs2.existsSync(taskFilePath)) {
                const content = fs2.readFileSync(taskFilePath, "utf-8");
                const lines = content.split("\n");
                for (const line of lines) {
                  const headerMatch = line.trim().match(/^#\s+(.+)$/);
                  if (headerMatch) {
                    sessionLabel = headerMatch[1].trim();
                    break;
                  }
                }
                if (!sessionLabel) {
                  for (const line of lines) {
                    const taskMatch = line.trim().match(/^[-*]\s*\[\s*\]\s+(.+)$/);
                    if (taskMatch) {
                      sessionLabel = taskMatch[1].trim();
                      break;
                    }
                  }
                }
                if (sessionLabel) {
                  this._addLog(`[Ralph] \u{1F3F7} \uC138\uC158 \uB77C\uBCA8 \uCD94\uCD9C: "${sessionLabel}"`);
                }
              }
            } catch (e) {
              this._addLog(`[Ralph] \u26A0 \uC138\uC158 \uB77C\uBCA8 \uCD94\uCD9C \uC2E4\uD328: ${e.message}`, "warn");
            }
            const gitResult = this.gitManager.initSession(wsRoot, sessionLabel);
            if (gitResult.success) {
              this._addLog(`[Ralph] \u{1F4CC} Git \uC6D0\uBCF8 \uBE0C\uB79C\uCE58: ${gitResult.originalBranch}`);
              if (gitResult.sessionBranch) {
                this._addLog(`[Ralph] \u{1F33F} Git \uC138\uC158 \uBE0C\uB79C\uCE58: ${gitResult.sessionBranch} (\uC791\uC5C5\uBCC4 \uBE0C\uB79C\uCE58 \u2192 \uC138\uC158 \u2192 \uC6D0\uBCF8 \uBAA8\uB4DC)`);
              }
            } else {
              this._addLog(`[Ralph] \u26A0 Git \uBE0C\uB79C\uCE58 \uAD00\uB9AC \uBE44\uD65C\uC131 \u2014 ${gitResult.error || "\uC54C \uC218 \uC5C6\uB294 \uC624\uB958"}`, "warn");
            }
          }
        }
        const progress = this.taskManager.getProgress();
        const startMsg = `\u{1F504} Ralph Loop started \u2014 ${progress.remaining} tasks remaining`;
        this._addLog(`[Ralph] ${startMsg}`);
        vscode2.window.showInformationMessage(startMsg);
        this._notifyStateChange();
        this._runNextIteration();
      }
      /**
       * Stop the Ralph Loop gracefully
       */
      async stop() {
        if (this.state === LoopState.IDLE && !this._codeReviewRunning)
          return;
        if (this._codeReviewRunning) {
          this._codeReviewCancelled = true;
          this._addLog("[Ralph] \u23F9 \uCF54\uB4DC \uB9AC\uBDF0 \uCDE8\uC18C \uC694\uCCAD");
        }
        this._stopCodeReviewWatcher();
        if (this.state === LoopState.IDLE) {
          this._addLog("[Ralph] \u23F9 \uCF54\uB4DC \uB9AC\uBDF0 \uCDE8\uC18C \uCC98\uB9AC \uC644\uB8CC");
          return;
        }
        this._sessionLock.release();
        this.state = LoopState.STOPPING;
        await this.cdpClient.cancelAllActiveConversations();
        this._addLog("[Ralph] \u23F9 \uB8E8\uD504 \uC815\uC9C0 \uC694\uCCAD \u2014 \uD604\uC7AC \uBC18\uBCF5 \uB9C8\uBB34\uB9AC \uC911...");
        this._notifyStateChange();
        if (this.loopTimer) {
          clearTimeout(this.loopTimer);
          this.loopTimer = null;
        }
        if (this._quotaResumeTimer) {
          clearTimeout(this._quotaResumeTimer);
          this._quotaResumeTimer = null;
        }
        this._pendingTaskQueue = [];
        this._endGitSession();
        this.state = LoopState.IDLE;
        this._startCodeReviewWatcherIfEnabled();
        vscode2.window.showInformationMessage("\u23F9 Ralph Loop stopped.");
        this._addLog("[Ralph] \u23F9 \uB8E8\uD504\uAC00 \uC815\uC9C0\uB418\uC5C8\uC2B5\uB2C8\uB2E4.");
        this._notifyStateChange();
      }
      /**
       * Dispose / cleanup
       */
      dispose() {
        this.disableAutoStart();
        this._stopCodeReviewWatcher();
        this.stop().catch(() => {
        });
      }
      // ─── Auto Start (FileSystemWatcher) ───────────────────────────────
      /**
       * Enable auto-start: watch for task file changes and auto-start Ralph Loop
       * PRD.md가 변경/생성되면 미완료 작업이 있을 때 자동으로 Ralph Loop 시작
       */
      enableAutoStart() {
        this.disableAutoStart();
        const workspaceFolders = vscode2.workspace.workspaceFolders;
        if (!workspaceFolders || workspaceFolders.length === 0) {
          this._addLog("[Ralph] \u26A0 autoStart: \uC6CC\uD06C\uC2A4\uD398\uC774\uC2A4 \uC5C6\uC74C \u2014 \uAC10\uC2DC \uBD88\uAC00", "warn");
          return;
        }
        const config = vscode2.workspace.getConfiguration("autoAntigravity");
        const taskFileName = config.get("ralphLoop.taskFile", "PRD.md");
        const wsRoot = workspaceFolders[0].uri.fsPath;
        const pattern = new vscode2.RelativePattern(wsRoot, taskFileName);
        this._autoStartWatcher = vscode2.workspace.createFileSystemWatcher(pattern);
        const handleFileChange = (uri) => {
          if (this._autoStartDebounceTimer) {
            clearTimeout(this._autoStartDebounceTimer);
          }
          this._autoStartDebounceTimer = setTimeout(() => {
            this._onTaskFileChanged(uri);
          }, 2e3);
        };
        this._autoStartWatcher.onDidChange(handleFileChange);
        this._autoStartWatcher.onDidCreate(handleFileChange);
        this._addLog(`[Ralph] \u{1F441} autoStart \uD65C\uC131\uD654 \u2014 ${taskFileName} \uAC10\uC2DC \uC2DC\uC791`);
      }
      /**
       * Enable auto-start once: identical to enableAutoStart but sets _forceNextAutoStart flag.
       * After the forced start, if autoStart config is false, the watcher is automatically disabled.
       */
      enableAutoStartOnce() {
        this._forceNextAutoStart = true;
        if (this._autoStartWatcher) {
          this._addLog("[Ralph] \u{1F441} enableAutoStartOnce: \uAE30\uC874 watcher \uD65C\uC6A9, _forceNextAutoStart \uC124\uC815");
          return;
        }
        this.enableAutoStart();
        this._addLog("[Ralph] \u{1F441} enableAutoStartOnce: \uC77C\uD68C\uC131 watcher \uC0DD\uC131 \uC644\uB8CC");
      }
      /**
       * Disable auto-start: stop watching for file changes
       */
      disableAutoStart() {
        if (this._autoStartDebounceTimer) {
          clearTimeout(this._autoStartDebounceTimer);
          this._autoStartDebounceTimer = null;
        }
        if (this._autoStartWatcher) {
          this._autoStartWatcher.dispose();
          this._autoStartWatcher = null;
          this._addLog("[Ralph] \u{1F441} autoStart \uBE44\uD65C\uC131\uD654 \u2014 \uAC10\uC2DC \uC911\uC9C0");
        }
      }
      /**
       * Handle task file change event — auto-start Ralph Loop if conditions met
       * @param {vscode.Uri} uri - Changed file URI
       */
      async _onTaskFileChanged(uri) {
        const filePath = uri.fsPath;
        this._addLog(`[Ralph] \u{1F4C4} \uC791\uC5C5 \uD30C\uC77C \uBCC0\uACBD \uAC10\uC9C0: ${path2.basename(filePath)}`);
        const forced = this._forceNextAutoStart;
        if (forced) {
          this._forceNextAutoStart = false;
          this._addLog("[Ralph] \u{1F513} _forceNextAutoStart \uD50C\uB798\uADF8 \uD65C\uC131 \u2014 autoStart \uC124\uC815 \uBB34\uC2DC\uD558\uACE0 \uC2DC\uC791");
        }
        if (this.state === LoopState.RUNNING) {
          const currentTaskFile = this.taskManager.getTaskFile();
          if (currentTaskFile && path2.resolve(filePath) === path2.resolve(currentTaskFile)) {
            this._addLog(`[Ralph] \u{1F4C4} \uD604\uC7AC \uC791\uC5C5 \uD30C\uC77C \uC790\uCCB4 \uBCC0\uACBD \uBB34\uC2DC (\uC2E4\uD589 \uC911): ${path2.basename(filePath)}`);
            return;
          }
          this._enqueueTaskRequest(filePath);
          if (forced) {
            const autoStartEnabled = vscode2.workspace.getConfiguration("autoAntigravity").get("ralphLoop.autoStart", false);
            if (!autoStartEnabled) {
              this.disableAutoStart();
            }
          }
          return;
        }
        this.taskManager.setTaskFile(filePath);
        if (this._context) {
          this._context.workspaceState.update("autoAntigravity.lastTaskFilePath", filePath);
        }
        if (this.taskManager.allTasksCompleted()) {
          this._addLog("[Ralph] \u2705 \uBAA8\uB4E0 \uC791\uC5C5\uC774 \uC774\uBBF8 \uC644\uB8CC \u2014 autoStart \uAC74\uB108\uB700");
          if (forced) {
            const autoStartEnabled = vscode2.workspace.getConfiguration("autoAntigravity").get("ralphLoop.autoStart", false);
            if (!autoStartEnabled) {
              this.disableAutoStart();
            }
          }
          return;
        }
        const progress = this.taskManager.getProgress();
        this._addLog(`[Ralph] \u{1F680} autoStart: ${progress.remaining}\uAC1C \uBBF8\uC644\uB8CC \uC791\uC5C5 \uAC10\uC9C0 \u2014 Ralph Loop \uC790\uB3D9 \uC2DC\uC791!`);
        vscode2.window.showInformationMessage(
          `\u{1F680} AutoAntigravity: PRD \uBCC0\uACBD \uAC10\uC9C0 \u2014 ${progress.remaining}\uAC1C \uC791\uC5C5\uC73C\uB85C Ralph Loop \uC790\uB3D9 \uC2DC\uC791`
        );
        if (forced) {
          const autoStartEnabled = vscode2.workspace.getConfiguration("autoAntigravity").get("ralphLoop.autoStart", false);
          if (!autoStartEnabled) {
            this.disableAutoStart();
          }
        }
        await this.start();
      }
      /**
       * Enqueue a task request for sequential processing after the current task completes.
       * Prevents duplicate entries for the same file path.
       * @param {string} filePath - Absolute path to the task file
       */
      _enqueueTaskRequest(filePath) {
        const alreadyQueued = this._pendingTaskQueue.some(
          (queuedPath) => queuedPath === filePath
        );
        if (alreadyQueued) {
          this._addLog(`[Ralph] \u{1F4CB} \uD050 \uC911\uBCF5 \uBB34\uC2DC \u2014 \uC774\uBBF8 \uB300\uAE30 \uC911: ${path2.basename(filePath)}`);
          return;
        }
        this._pendingTaskQueue.push(filePath);
        this._addLog(`[Ralph] \u{1F4CB} \uC791\uC5C5 \uD050\uC5D0 \uCD94\uAC00 (${this._pendingTaskQueue.length}\uAC1C \uB300\uAE30): ${path2.basename(filePath)}`);
      }
      /**
       * Process the next queued task request.
       * Dequeues one task from _pendingTaskQueue, sets up the task file, and calls start().
       * Called after the current task completes to chain queued work.
       * @returns {boolean} true if a queued task was started, false if queue was empty
       */
      async _processNextQueuedTask() {
        if (this._pendingTaskQueue.length === 0) {
          this._addLog("[Ralph] \u{1F4CB} \uB300\uAE30 \uD050 \uBE44\uC5B4 \uC788\uC74C \u2014 \uCD94\uAC00 \uC791\uC5C5 \uC5C6\uC74C");
          return false;
        }
        const filePath = this._pendingTaskQueue.shift();
        this._addLog(`[Ralph] \u{1F4CB} \uD050\uC5D0\uC11C \uB2E4\uC74C \uC791\uC5C5 \uAEBC\uB0C4 (\uB0A8\uC740 \uB300\uAE30: ${this._pendingTaskQueue.length}): ${path2.basename(filePath)}`);
        this.taskManager.setTaskFile(filePath);
        if (this._context) {
          this._context.workspaceState.update("autoAntigravity.lastTaskFilePath", filePath);
        }
        if (this.taskManager.allTasksCompleted()) {
          this._addLog(`[Ralph] \u2705 \uD050 \uC791\uC5C5 \uD30C\uC77C\uC758 \uBAA8\uB4E0 \uC791\uC5C5\uC774 \uC774\uBBF8 \uC644\uB8CC: ${path2.basename(filePath)}`);
          return this._processNextQueuedTask();
        }
        const progress = this.taskManager.getProgress();
        this._addLog(`[Ralph] \u{1F680} \uD050 \uC791\uC5C5 \uC2DC\uC791: ${progress.remaining}\uAC1C \uBBF8\uC644\uB8CC \uC791\uC5C5 \u2014 ${path2.basename(filePath)}`);
        this.state = LoopState.IDLE;
        await this.start();
        return true;
      }
      /**
       * Get the list of queued task requests for sidebar display.
       * Returns a shallow copy to prevent external mutation.
       * @returns {Array<{filePath: string, fileName: string}>} Queued task entries
       */
      getQueuedTasks() {
        return this._pendingTaskQueue.map((filePath) => ({
          filePath,
          fileName: path2.basename(filePath)
        }));
      }
      // ─── CDP Helpers ──────────────────────────────────────────────────
      // ─── Internal Loop Logic ──────────────────────────────────────────
      async _runNextIteration() {
        if (this.state !== LoopState.RUNNING)
          return;
        const config = vscode2.workspace.getConfiguration("autoAntigravity");
        const maxIterations = config.get("ralphLoop.maxIterations", 50);
        if (this.currentIteration >= maxIterations) {
          const msg = `\u{1F3C1} Ralph Loop reached max iterations (${maxIterations}). Stopping.`;
          this._addLog(`[Ralph] ${msg}`, "warn");
          vscode2.window.showInformationMessage(msg);
          this._endGitSession();
          this.state = LoopState.IDLE;
          this._startCodeReviewWatcherIfEnabled();
          this._notifyStateChange();
          return;
        }
        if (this.consecutiveErrors >= 3) {
          const msg = `\u274C \uC5F0\uC18D ${this.consecutiveErrors}\uD68C \uC5D0\uB7EC \uBC1C\uC0DD \u2014 \uB8E8\uD504\uB97C \uC790\uB3D9 \uC815\uC9C0\uD569\uB2C8\uB2E4.`;
          this._addLog(`[Ralph] ${msg}`, "error");
          vscode2.window.showErrorMessage(`Ralph Loop: ${msg}
\uB9C8\uC9C0\uB9C9 \uC5D0\uB7EC: ${this.lastError}`);
          this._endGitSession();
          this.state = LoopState.IDLE;
          this._startCodeReviewWatcherIfEnabled();
          this._notifyStateChange();
          return;
        }
        const enableParallel = config.get("ralphLoop.enableParallel", true);
        const taskGroup = this.taskManager.getNextTaskGroup();
        if (taskGroup.tasks.length === 0) {
          if (this._pendingTaskQueue.length > 0) {
            this._addLog("[Ralph] \u{1F4CB} \uD604\uC7AC PRD \uC791\uC5C5 \uC644\uB8CC \u2014 \uB300\uAE30 \uD050\uC5D0\uC11C \uB2E4\uC74C \uC791\uC5C5 \uC2DC\uC791");
            this._endGitSession();
            await this._processNextQueuedTask();
            return;
          }
          this._endGitSession();
          this._addLog("[Ralph] \u2705 \uBAA8\uB4E0 \uC791\uC5C5\uC774 \uC644\uB8CC\uB418\uC5C8\uC2B5\uB2C8\uB2E4!");
          if (this.onAllTasksCompleteCallback) {
            try {
              const sessionLabel = this.taskManager.getSessionLabel();
              const tasks = this.taskManager.parseTasks();
              this.onAllTasksCompleteCallback(sessionLabel, tasks, this.currentIteration);
            } catch (cbErr) {
              this._addLog(`[Ralph] \u26A0 onAllTasksCompleteCallback \uC5D0\uB7EC: ${cbErr.message}`, "warn");
            }
          }
          vscode2.window.showInformationMessage("\u{1F389} Ralph Loop: All tasks completed!");
          this.state = LoopState.IDLE;
          this._startCodeReviewWatcherIfEnabled();
          this._notifyStateChange();
          return;
        }
        if (taskGroup.parallel && enableParallel && taskGroup.tasks.length > 1) {
          this.currentIteration++;
          const progress = this.taskManager.getProgress();
          this._addLog(`[Ralph] \u2550\u2550\u2550 \uBC18\uBCF5 ${this.currentIteration} (\uBCD1\uB82C ${taskGroup.tasks.length}\uAC1C) \u2550\u2550\u2550`);
          this._addLog(`[Ralph] \uC9C4\uD589: ${progress.completed}/${progress.total}`);
          this._notifyStateChange();
          try {
            if (!this._parallelRunner) {
              this._parallelRunner = new ParallelTaskRunner(this);
            }
            this._sessionLock.acquire(this.currentIteration, `\uBCD1\uB82C \uADF8\uB8F9: ${taskGroup.tasks.length}\uAC1C`);
            const result = await this._parallelRunner.runParallelGroup(taskGroup.tasks, this.currentIteration);
            this._sessionLock.release();
            if (result.success) {
              this.consecutiveErrors = 0;
              this.lastError = null;
              this._addLog(`[Ralph] \u2705 \uBCD1\uB82C \uADF8\uB8F9 \uC644\uB8CC: ${result.completed}\uAC1C \uC791\uC5C5`);
              this.progressTracker.appendProgress(
                this.currentIteration,
                `\uBCD1\uB82C \uADF8\uB8F9 (${result.completed}\uAC1C)`,
                "completed"
              );
            } else {
              this.consecutiveErrors++;
              this.lastError = result.errors.join("; ");
              this._addLog(`[Ralph] \u26A0 \uBCD1\uB82C \uADF8\uB8F9 \uBD80\uBD84 \uC644\uB8CC: ${result.completed}\uAC1C \uC131\uACF5, ${result.errors.length}\uAC1C \uC5D0\uB7EC`, "warn");
              this.progressTracker.appendProgress(
                this.currentIteration,
                `\uBCD1\uB82C \uADF8\uB8F9 (\uBD80\uBD84 \uC644\uB8CC: ${result.completed}\uAC1C)`,
                "partial",
                result.errors.join("; ")
              );
            }
          } catch (e) {
            this._sessionLock.release();
            if (e.message === "QUOTA_REACHED") {
              this._addLog(`[Ralph] \u{1F504} \uBCD1\uB82C \uADF8\uB8F9 \uC791\uC5C5\uC744 \uB2E4\uC2DC \uC2DC\uB3C4\uD558\uAE30 \uC704\uD574 \uBC18\uBCF5 \uD69F\uC218\uB97C \uB418\uB3CC\uB9BD\uB2C8\uB2E4`);
              this.currentIteration--;
              this.lastError = null;
              this.consecutiveErrors = 0;
            } else if (e.message === "QUOTA_PAUSE_CANCELLED") {
              this._addLog("[Ralph] \u26A0 \uBCD1\uB82C \uADF8\uB8F9: Quota \uB300\uAE30 \uC911 \uB8E8\uD504 \uC815\uC9C0\uB428");
              this.lastError = null;
              this.consecutiveErrors = 0;
            } else {
              this.consecutiveErrors++;
              this.lastError = e.message;
              this._addLog(`[Ralph] \u274C \uBCD1\uB82C \uADF8\uB8F9 \uC5D0\uB7EC: ${e.message}`, "error");
              vscode2.window.showErrorMessage(`Ralph Loop \uBCD1\uB82C \uC5D0\uB7EC: ${e.message}`);
            }
          }
        } else {
          const task = taskGroup.tasks[0];
          this.currentIteration++;
          const progress = this.taskManager.getProgress();
          this._addLog(`[Ralph] \u2550\u2550\u2550 \uBC18\uBCF5 ${this.currentIteration} \u2550\u2550\u2550`);
          this._addLog(`[Ralph] \uC791\uC5C5: ${task.text}`);
          this._addLog(`[Ralph] \uC9C4\uD589: ${progress.completed}/${progress.total}`);
          this._notifyStateChange();
          const autoCommit = config.get("ralphLoop.autoCommit", true);
          if (autoCommit) {
            const branchResult = this.gitManager.startTaskBranch(task.text, this.currentIteration);
            if (branchResult.success) {
              this._addLog(`[Ralph] \u{1F33F} \uC791\uC5C5 \uBE0C\uB79C\uCE58: ${branchResult.workBranch}`);
            } else if (branchResult.error) {
              this._addLog(`[Ralph] \u26A0 \uC791\uC5C5 \uBE0C\uB79C\uCE58 \uC0DD\uC131 \uC2E4\uD328: ${branchResult.error}`, "warn");
            }
          }
          try {
            const tasksBeforeSnapshot = this.taskManager.parseTasks();
            const taskCountBefore = tasksBeforeSnapshot.length;
            const taskTextsBefore = new Set(tasksBeforeSnapshot.map((t2) => t2.text));
            const prompt = this._buildAgentPrompt(task, this.currentIteration, progress);
            this._sessionLock.acquire(this.currentIteration, task.text);
            this._addLog("[Ralph] \u{1F4E4} \uC5D0\uC774\uC804\uD2B8\uC5D0 \uD504\uB86C\uD504\uD2B8 \uC804\uC1A1 \uC911...");
            await this._sendToAgent(prompt);
            this._addLog("[Ralph] \u2705 \uC5D0\uC774\uC804\uD2B8\uC5D0 \uD504\uB86C\uD504\uD2B8 \uC804\uC1A1 \uC644\uB8CC");
            this._addLog("[Ralph] \u23F3 \uC5D0\uC774\uC804\uD2B8 \uC791\uC5C5 \uC644\uB8CC \uB300\uAE30 \uC911...");
            await this._waitForAgentCompletion();
            this._addLog("[Ralph] \u2705 \uC5D0\uC774\uC804\uD2B8 \uC791\uC5C5 \uC644\uB8CC \uAC10\uC9C0");
            const quotaInfo = await this.cdpClient.checkResponseForToolQuota();
            if (quotaInfo) {
              await this._enterQuotaPause(quotaInfo.waitMs, quotaInfo.refreshLabel, quotaInfo.wsUrl);
            }
            this.taskManager.markTaskComplete(task.line);
            this.progressTracker.appendProgress(
              this.currentIteration,
              task.text,
              "completed"
            );
            this._sessionLock.release();
            this._addLog(`[Ralph] \u2705 \uC791\uC5C5 \uC644\uB8CC: ${task.text}`);
            if (this.onTaskCompleteCallback) {
              try {
                const newImages = this._findImageByName(task.text);
                this.onTaskCompleteCallback(task.text, this.currentIteration, progress, newImages);
              } catch (cbErr) {
                this._addLog(`[Ralph] \u26A0 onTaskCompleteCallback \uC5D0\uB7EC: ${cbErr.message}`, "warn");
              }
            }
            this._detectPrdChanges(tasksBeforeSnapshot, taskCountBefore, taskTextsBefore, this.currentIteration);
            const enableCodeReview = config.get("ralphLoop.enableCodeReview", false);
            if (enableCodeReview && this.state === LoopState.RUNNING) {
              await this.runCodeReview(task.text, this.currentIteration);
            }
            if (autoCommit) {
              this.gitManager.commitIteration(this.currentIteration, task.text);
              const autoDeleteBranch = config.get("ralphLoop.autoDeleteBranch", true);
              const mergeResult = this.gitManager.endTaskBranch(autoDeleteBranch);
              if (!mergeResult.success) {
                this._addLog(`[Git] \u26A0 \uBA38\uC9C0 \uC911 \uBB38\uC81C: ${mergeResult.error}`, "warn");
              }
            }
            this.consecutiveErrors = 0;
            this.lastError = null;
          } catch (e) {
            this._sessionLock.release();
            if (e.message === "QUOTA_REACHED") {
              this._addLog(`[Ralph] \u{1F504} \uB3D9\uC77C\uD55C \uC791\uC5C5\uC744 \uB2E4\uC2DC \uC2DC\uB3C4\uD558\uAE30 \uC704\uD574 \uBC18\uBCF5 \uD69F\uC218\uB97C \uB418\uB3CC\uB9BD\uB2C8\uB2E4 (${task.text})`);
              this.currentIteration--;
              this.lastError = null;
              this.consecutiveErrors = 0;
            } else if (e.message === "QUOTA_PAUSE_CANCELLED") {
              this._addLog("[Ralph] \u26A0 Quota \uB300\uAE30 \uC911 \uB8E8\uD504 \uC815\uC9C0\uB428");
              this.lastError = null;
              this.consecutiveErrors = 0;
            } else {
              this.consecutiveErrors++;
              this.lastError = e.message;
              const errMsg = `\uBC18\uBCF5 ${this.currentIteration} \uC5D0\uB7EC: ${e.message}`;
              this._addLog(`[Ralph] \u274C ${errMsg}`, "error");
              vscode2.window.showErrorMessage(`Ralph Loop \uC5D0\uB7EC: ${errMsg}`);
              this.progressTracker.appendProgress(
                this.currentIteration,
                task.text,
                "failed",
                e.message
              );
            }
          }
        }
        this._notifyStateChange();
        if (this.state === LoopState.RUNNING) {
          const delay = config.get("ralphLoop.iterationDelayMs", 1500);
          this._addLog(`[Ralph] \u23F1 \uB2E4\uC74C \uBC18\uBCF5\uAE4C\uC9C0 ${delay}ms \uB300\uAE30...`);
          this.loopTimer = setTimeout(() => this._runNextIteration(), delay);
        }
      }
      /**
       * Build the prompt to send to the agent
       */
      _buildAgentPrompt(task, iteration, progress) {
        const progressFilePath = this.progressTracker.getProgressFilePath();
        const taskFilePath = this.taskManager.getTaskFile();
        const config = vscode2.workspace.getConfiguration("autoAntigravity");
        const allowPrdMod = config.get("ralphLoop.allowPrdModification", false);
        let prompt = `# Ralph Loop \u2014 Iteration ${iteration}

`;
        prompt += `## Current Task
${task.text}

`;
        prompt += `## Progress
- Completed: ${progress.completed}/${progress.total}
- Remaining: ${progress.remaining}

`;
        prompt += `## Instructions
`;
        prompt += `1. Read the task file at \`${taskFilePath}\` for full context
`;
        prompt += `2. Check progress at \`${progressFilePath}\` for what's been done
`;
        prompt += `3. Complete EXACTLY ONE task: "${task.text}"
`;
        prompt += `4. Do NOT modify the progress file \u2014 it is managed automatically
`;
        prompt += `5. When done, verify your changes work correctly
`;
        if (allowPrdMod) {
          prompt += `6. PRD \uC218\uC815 \uD5C8\uC6A9: \uC791\uC5C5 \uC218\uD589 \uC911 PRD\uC5D0 \uC0C8\uB85C\uC6B4 \uD0DC\uC2A4\uD06C \uCD94\uAC00/\uBCC0\uACBD\uC774 \uD544\uC694\uD558\uBA74 \`${taskFilePath}\`\uB97C \uC9C1\uC811 \uC218\uC815\uD558\uC138\uC694
`;
          prompt += `   - \uC0C8 \uD0DC\uC2A4\uD06C \uCD94\uAC00: \`- [ ] \uD0DC\uC2A4\uD06C \uC124\uBA85\` \uD615\uC2DD\uC73C\uB85C \uCD94\uAC00
`;
          prompt += `   - \uAE30\uC874 \uBBF8\uC644\uB8CC \uD0DC\uC2A4\uD06C \uC218\uC815: \uCCB4\uD06C\uBC15\uC2A4 \uD615\uC2DD(\`- [ ]\`)\uC744 \uC720\uC9C0\uD558\uB418 \uB0B4\uC6A9\uC744 \uBCC0\uACBD
`;
          prompt += `   - \u26A0 \`- [x]\`\uB85C \uB9C8\uD0B9\uD558\uC9C0 \uB9C8\uC138\uC694 \u2014 \uC644\uB8CC \uCC98\uB9AC\uB294 \uC790\uB3D9 \uAD00\uB9AC\uB429\uB2C8\uB2E4
`;
          prompt += `   - \u26A0 \uC774\uBBF8 \uC644\uB8CC\uB41C \uD0DC\uC2A4\uD06C(\`- [x]\`)\uB294 \uC218\uC815\uD558\uC9C0 \uB9C8\uC138\uC694
`;
        }
        prompt = prompt.replace(/\\n/g, "\n");
        return prompt;
      }
      /**
       * Send prompt to Antigravity agent — FULLY CDP-BASED
       * 1. Get CDP target matching CURRENT workspace name
       * 2. CDP Ctrl+L → new chat session
       * 2.5. (optional) Insert @<media file path> references for each mediaPaths entry
       * 3. Runtime.evaluate → find chat textarea + focus + insert text (all in one call)
       * 4. CDP Enter → submit
       * @param {string} prompt - The prompt text to send
       * @param {string[]} [mediaPaths=[]] - Optional array of absolute media file paths to attach via @reference
       */
      async _sendToAgent(prompt, mediaPaths = []) {
        const delay = (ms) => new Promise((r) => setTimeout(r, ms));
        const mainTarget = await this.cdpClient.findMainTarget(true);
        const targetWsUrl = mainTarget.webSocketDebuggerUrl;
        this.cdpClient.setLastAgentTargetWsUrl(targetWsUrl);
        const sendKey = async (type, params) => {
          await this.cdpClient.sendCommand(targetWsUrl, "Input.dispatchKeyEvent", { type, ...params }, 5e3);
        };
        const newChatCmds = [
          "antigravity.startNewConversation",
          "antigravity.prioritized.chat.openNewConversation",
          "welcome.newWorkspaceChat"
        ];
        let newChatOk = false;
        for (const cmd of newChatCmds) {
          try {
            await vscode2.commands.executeCommand(cmd);
            this._addLog("[Ralph] \u{1F195} \uC0C8 \uB300\uD654 \uC2DC\uC791: " + cmd);
            newChatOk = true;
            break;
          } catch (e) {
          }
        }
        if (!newChatOk) {
          this._addLog("[Ralph] \u26A0 \uC0C8 \uB300\uD654 \uC0DD\uC131 \uC2E4\uD328", "warn");
        }
        await delay(2e3);
        if (mediaPaths && mediaPaths.length > 0) {
          this._addLog(`[Ralph] \u{1F4CE} \uBBF8\uB514\uC5B4 \uD30C\uC77C ${mediaPaths.length}\uAC1C \uCCA8\uBD80 \uC911...`);
          const workspaceFolders = vscode2.workspace.workspaceFolders;
          const workspaceRoot = workspaceFolders && workspaceFolders.length > 0 ? workspaceFolders[0].uri.fsPath : null;
          for (const mediaPath of mediaPaths) {
            let refPath = mediaPath;
            if (workspaceRoot && mediaPath.startsWith(workspaceRoot)) {
              refPath = mediaPath.substring(workspaceRoot.length);
              refPath = refPath.replace(/\\/g, "/");
              if (refPath.startsWith("/"))
                refPath = refPath.substring(1);
            }
            const atRef = `@${refPath} `;
            try {
              await this.cdpClient.sendCommand(targetWsUrl, "Input.insertText", {
                text: atRef
              }, 5e3);
              this._addLog(`[Ralph]   \u{1F4CE} \uBBF8\uB514\uC5B4 \uCC38\uC870 \uC0BD\uC785: ${atRef.trim()}`);
            } catch (e) {
              this._addLog(`[Ralph]   \u26A0 \uBBF8\uB514\uC5B4 \uCC38\uC870 \uC0BD\uC785 \uC2E4\uD328: ${refPath} \u2014 ${e.message}`, "warn");
            }
            await delay(500);
          }
          this._addLog("[Ralph] \u2705 \uBBF8\uB514\uC5B4 \uCC38\uC870 \uC0BD\uC785 \uC644\uB8CC");
        }
        try {
          const focusResult = await this.cdpClient.sendCommand(targetWsUrl, "Runtime.evaluate", {
            expression: [
              "(function() {",
              "  var ceSelectors = [",
              '    ".cursor-text[contenteditable]",',
              '    ".cursor-text[role]",',
              '    "[contenteditable].rounded",',
              '    "[contenteditable]:not(.xterm-helper-textarea)",',
              "  ];",
              "  for (var i = 0; i < ceSelectors.length; i++) {",
              "    var ce = document.querySelector(ceSelectors[i]);",
              "    if (ce) {",
              "      ce.focus();",
              '      return "FOCUSED:" + ceSelectors[i];',
              "    }",
              "  }",
              "  var taSelectors = [",
              '    ".interactive-input-part .monaco-editor textarea",',
              '    ".chat-input-part .monaco-editor textarea",',
              '    ".chat-editor-input textarea",',
              "  ];",
              "  for (var j = 0; j < taSelectors.length; j++) {",
              "    var el = document.querySelector(taSelectors[j]);",
              "    if (el) {",
              "      el.focus();",
              '      return "FOCUSED:" + taSelectors[j];',
              "    }",
              "  }",
              '  var ta = document.querySelectorAll("textarea").length;',
              '  var ce2 = document.querySelectorAll("[contenteditable]").length;',
              '  return "NOT_FOUND|ta=" + ta + "|ce=" + ce2;',
              "})()"
            ].join("\n"),
            returnByValue: true
          }, 1e4);
          const focusVal = focusResult && focusResult.result ? focusResult.result.value : "";
          this._addLog("[Ralph] \uC785\uB825\uCC3D \uD3EC\uCEE4\uC2A4: " + focusVal);
          if (typeof focusVal === "string" && focusVal.startsWith("NOT_FOUND")) {
            throw new Error(focusVal);
          }
        } catch (e) {
          throw new Error("\uCC44\uD305 \uC785\uB825\uCC3D \uD3EC\uCEE4\uC2A4 \uC2E4\uD328: " + e.message);
        }
        await delay(200);
        const lines = prompt.trimEnd().split("\n");
        this._addLog(`[Ralph] \u{1F4DD} ${lines.length}\uC904 \uD504\uB86C\uD504\uD2B8 \uC0BD\uC785 \uC911 (CDP Input \uBC29\uC2DD)...`);
        try {
          for (let i = 0; i < lines.length; i++) {
            if (lines[i].length > 0) {
              await this.cdpClient.sendCommand(targetWsUrl, "Input.insertText", {
                text: lines[i]
              }, 5e3);
            }
            if (i < lines.length - 1) {
              await this.cdpClient.sendCommand(targetWsUrl, "Input.dispatchKeyEvent", {
                type: "keyDown",
                key: "Enter",
                code: "Enter",
                windowsVirtualKeyCode: 13,
                nativeVirtualKeyCode: 13,
                modifiers: 8
                // Shift modifier
              }, 5e3);
              await this.cdpClient.sendCommand(targetWsUrl, "Input.dispatchKeyEvent", {
                type: "keyUp",
                key: "Enter",
                code: "Enter",
                windowsVirtualKeyCode: 13,
                nativeVirtualKeyCode: 13,
                modifiers: 8
              }, 5e3);
            }
          }
          this._addLog("[Ralph] \u2705 \uD504\uB86C\uD504\uD2B8 \uD14D\uC2A4\uD2B8 \uC0BD\uC785 \uC644\uB8CC");
        } catch (e) {
          throw new Error("\uD14D\uC2A4\uD2B8 \uC0BD\uC785 \uC2E4\uD328: " + e.message);
        }
        await delay(500);
        try {
          await sendKey("keyDown", {
            key: "Enter",
            code: "Enter",
            windowsVirtualKeyCode: 13,
            nativeVirtualKeyCode: 13,
            text: "\r",
            unmodifiedText: "\r",
            modifiers: 0
          });
          await sendKey("char", {
            key: "Enter",
            code: "Enter",
            windowsVirtualKeyCode: 13,
            nativeVirtualKeyCode: 13,
            text: "\r",
            unmodifiedText: "\r",
            modifiers: 0
          });
          await sendKey("keyUp", {
            key: "Enter",
            code: "Enter",
            windowsVirtualKeyCode: 13,
            nativeVirtualKeyCode: 13,
            modifiers: 0
          });
          await this.cdpClient.evaluateOnTarget(targetWsUrl, `
                (function() {
                    var selectors = [
                        'button[data-tooltip-id="input-send-button-send-tooltip"]',
                        '.chat-execute-button',
                        'button[aria-label="Send"]',
                        'button[aria-label="\uBCF4\uB0B4\uAE30"]'
                    ];
                    for (var i = 0; i < selectors.length; i++) {
                        var btn = document.querySelector(selectors[i]);
                        if (btn && !btn.disabled) {
                            btn.click();
                            return;
                        }
                    }
                })();
            `);
          this._addLog("[Ralph] \u2705 Enter \uC804\uC1A1 \uC644\uB8CC");
        } catch (e) {
          throw new Error("Enter \uC804\uC1A1 \uC2E4\uD328: " + e.message);
        }
      }
      /**
       * CDP를 사용하여 채팅 UI에서 마지막 에이전트(assistant) 응답 텍스트를 추출합니다.
       * 텔레그램 일반 대화 기능에서 AI 응답을 가져와 전송하는 데 사용됩니다.
       * @returns {Promise<string|null>} 마지막 에이전트 응답 텍스트, 없으면 null
       */
      async _getLastAgentResponse() {
        let wsUrl = this.cdpClient.getLastAgentTargetWsUrl();
        if (!wsUrl) {
          try {
            const target = await this.cdpClient.findMainTarget(false);
            if (target && target.webSocketDebuggerUrl) {
              wsUrl = target.webSocketDebuggerUrl;
            } else {
              return null;
            }
          } catch (e) {
            this._addLog(`[Ralph] \u26A0 _getLastAgentResponse: CDP \uD0C0\uAC9F \uC5C6\uC74C \u2014 ${e.message}`, "warn");
            return null;
          }
        }
        try {
          const result = await this.cdpClient.evaluateOnTarget(wsUrl, `
                (function() {
                    var MAX_LEN = 4000;
                    function truncate(text) {
                        text = (text || '').trim();
                        if (!text) return null;
                        return text.length > MAX_LEN ? text.substring(0, MAX_LEN) + '...' : text;
                    }

                    // \u2500\u2500 Strategy 1: Antigravity-specific selectors \u2500\u2500
                    var selectors = [
                        // Antigravity/Cursor-style chat UI
                        '[data-role="assistant"]',
                        '[data-turn-role="assistant"]',
                        '.assistant-message',
                        '.ai-message',
                        '.response-markdown',
                        '.chat-response-content',
                        '.agent-response',
                        '.assistant-message .message-content',
                        '.chat-message-content',
                        // Generic chat patterns
                        '[class*="assistant"][class*="message"]',
                        '[class*="response"][class*="content"]',
                        '[class*="agent"][class*="message"]',
                    ];

                    for (var i = 0; i < selectors.length; i++) {
                        try {
                            var els = document.querySelectorAll(selectors[i]);
                            if (els.length > 0) {
                                var last = els[els.length - 1];
                                var text = truncate(last.innerText || last.textContent);
                                if (text && text.length > 10) return text;
                            }
                        } catch (e) { /* selector parse error \u2014 skip */ }
                    }

                    // \u2500\u2500 Strategy 2: Turn-based containers \u2500\u2500
                    var turnSelectors = [
                        '[class*="turn"]',
                        '[class*="Turn"]',
                        '.chat-turn',
                        '.conversation-turn',
                        '.message-group',
                        '[class*="message-row"]',
                        '[class*="chat-row"]',
                    ];
                    for (var t = 0; t < turnSelectors.length; t++) {
                        try {
                            var turns = document.querySelectorAll(turnSelectors[t]);
                            if (turns.length > 1) {
                                // \uC5ED\uC21C\uC73C\uB85C user\uAC00 \uC544\uB2CC \uB9C8\uC9C0\uB9C9 \uD134 \uCC3E\uAE30
                                for (var j = turns.length - 1; j >= 0; j--) {
                                    var turn = turns[j];
                                    var attrs = (turn.getAttribute('data-role') || '') +
                                                (turn.getAttribute('data-turn-role') || '') +
                                                (turn.className || '');
                                    var lower = attrs.toLowerCase();
                                    if (lower.indexOf('user') !== -1 || lower.indexOf('human') !== -1) continue;
                                    var text = truncate(turn.innerText || turn.textContent);
                                    if (text && text.length > 30) return text;
                                }
                            }
                        } catch (e) { /* skip */ }
                    }

                    // \u2500\u2500 Strategy 3: Broad heuristic \u2014 find large text blocks near chat input \u2500\u2500
                    // Antigravity chat input uses .cursor-text[contenteditable]
                    var chatInput = document.querySelector('.cursor-text[contenteditable]');
                    if (chatInput) {
                        // \uCC44\uD305 \uC785\uB825\uCC3D\uC758 \uBD80\uBAA8 \uCEE8\uD14C\uC774\uB108\uC5D0\uC11C \uD070 \uD14D\uC2A4\uD2B8 \uBE14\uB85D\uB4E4\uC744 \uCC3E\uB294\uB2E4
                        var container = chatInput;
                        // \uC0C1\uC704 5\uB2E8\uACC4\uAE4C\uC9C0 \uC62C\uB77C\uAC10
                        for (var up = 0; up < 8 && container.parentElement; up++) {
                            container = container.parentElement;
                        }
                        // container \uB0B4\uC5D0\uC11C \uAE34 \uD14D\uC2A4\uD2B8\uB97C \uAC00\uC9C4 div\uB4E4\uC744 \uC5ED\uC21C\uD0D0\uC0C9
                        var blocks = container.querySelectorAll('div, section, article');
                        var candidates = [];
                        for (var b = 0; b < blocks.length; b++) {
                            var block = blocks[b];
                            // \uC785\uB825\uCC3D \uC790\uCCB4 \uB610\uB294 \uD558\uC704 \uC785\uB825 \uC601\uC5ED\uC740 \uC81C\uC678
                            if (block.querySelector('.cursor-text[contenteditable]')) continue;
                            if (block.getAttribute('contenteditable')) continue;
                            var blockText = (block.innerText || '').trim();
                            if (blockText.length > 50 && block.children.length > 0) {
                                candidates.push({ el: block, len: blockText.length });
                            }
                        }
                        // \uAC00\uC7A5 \uB9C8\uC9C0\uB9C9\uC5D0 \uC704\uCE58\uD55C \uCDA9\uBD84\uD788 \uD070 \uBE14\uB85D\uC744 \uC120\uD0DD
                        if (candidates.length > 0) {
                            var last = candidates[candidates.length - 1];
                            var text = truncate(last.el.innerText);
                            if (text && text.length > 30) return text;
                        }
                    }

                    return null;
                })()
            `, 1e4);
          const val = result && result.result ? result.result.value : null;
          return val || null;
        } catch (e) {
          this._addLog(`[Ralph] \u26A0 _getLastAgentResponse \uC5D0\uB7EC: ${e.message}`, "warn");
          return null;
        }
      }
      /**
       * Wait for the agent to finish working
       * Uses CDP to check Send button disabled state — when Send button is enabled, agent is done
       */
      async _waitForAgentCompletion() {
        const MAX_WAIT_MS = 36e5;
        const POLL_INTERVAL_MS = 1e3;
        const INITIAL_WAIT_MS = 3e3;
        const IDLE_CONFIRMS_NEEDED = 1;
        const delay = (ms) => new Promise((r) => setTimeout(r, ms));
        let targetWsUrl = this.cdpClient.getLastAgentTargetWsUrl();
        if (!targetWsUrl) {
          try {
            const target = await this.cdpClient.findMainTarget(false);
            targetWsUrl = target.webSocketDebuggerUrl;
          } catch (e) {
            this._addLog("[Ralph] \u26A0 CDP \uD0C0\uAC9F \uCC3E\uAE30 \uC2E4\uD328 \u2014 \uC2DC\uAC04 \uAE30\uBC18 \uB300\uAE30(60\uCD08)\uB85C \uB300\uCCB4: " + e.message, "warn");
            await delay(6e4);
            return;
          }
        }
        this._addLog("[Ralph] \u{1F4E1} CDP \uC5D0\uC774\uC804\uD2B8 \uD65C\uB3D9 \uBAA8\uB2C8\uD130\uB9C1 \uC2DC\uC791 (\uD0C0\uAC9F: " + targetWsUrl.substring(targetWsUrl.lastIndexOf("/") + 1, targetWsUrl.lastIndexOf("/") + 13) + "...)");
        this._addLog("[Ralph] \u23F3 \uC5D0\uC774\uC804\uD2B8 \uC2DC\uC791 \uB300\uAE30 (" + INITIAL_WAIT_MS / 1e3 + "\uCD08)...");
        await delay(INITIAL_WAIT_MS);
        const diag = await this.cdpClient.isAgentBusy(targetWsUrl, true);
        if (diag.buttons && diag.buttons.length > 0) {
          this._addLog("[Ralph] \u{1F50D} DOM \uBC84\uD2BC \uC9C4\uB2E8 (" + diag.buttons.length + "\uAC1C):");
          diag.buttons.forEach((btn, idx) => {
            this._addLog("[Ralph]   [" + idx + "] " + btn);
          });
        } else {
          this._addLog("[Ralph] \u{1F50D} DOM \uBC84\uD2BC \uC9C4\uB2E8: \uBC84\uD2BC \uC5C6\uC74C");
        }
        if (diag.inputState) {
          this._addLog("[Ralph] \u{1F50D} \uC785\uB825\uCC3D \uC0C1\uD0DC: " + JSON.stringify(diag.inputState));
        }
        let elapsed = INITIAL_WAIT_MS;
        let consecutiveIdleCount = 0;
        let everSeenBusy = false;
        let previousReason = null;
        while (elapsed < MAX_WAIT_MS) {
          if (this.state !== LoopState.RUNNING && this.state !== LoopState.IDLE) {
            this._addLog("[Ralph] \u26A0 \uB8E8\uD504 \uC0C1\uD0DC \uBCC0\uACBD \u2014 \uB300\uAE30 \uCDE8\uC18C");
            return;
          }
          if (this._codeReviewCancelled) {
            this._addLog("[Ralph] \u26A0 \uCF54\uB4DC \uB9AC\uBDF0 \uCDE8\uC18C\uB428 \u2014 \uB300\uAE30 \uC911\uB2E8");
            return;
          }
          let status = await this.cdpClient.isAgentBusy(targetWsUrl);
          if (!status.busy) {
            try {
              const allTargets = await this.cdpClient.findAllWorkbenchTargets();
              for (const t2 of allTargets) {
                if (t2.webSocketDebuggerUrl === targetWsUrl)
                  continue;
                const altStatus = await this.cdpClient.isAgentBusy(t2.webSocketDebuggerUrl);
                if (altStatus.busy) {
                  status = altStatus;
                  targetWsUrl = t2.webSocketDebuggerUrl;
                  this._addLog("[Ralph] \u{1F500} \uC5D0\uC774\uC804\uD2B8 \uD65C\uB3D9 \uAC10\uC9C0: \uAC19\uC740 \uC6CC\uD06C\uC2A4\uD398\uC774\uC2A4 \uB2E4\uB978 \uC708\uB3C4\uC6B0 (" + (t2.title || "").substring(0, 40) + ")");
                  break;
                }
              }
            } catch (e) {
            }
          }
          if (status.busy && status.reason === "send_btn_disabled" && previousReason === "cancel_btn_present") {
            this._addLog("[Ralph] \u2705 \uC5D0\uC774\uC804\uD2B8 \uC911\uB2E8/\uC644\uB8CC \uAC10\uC9C0 \u2014 Cancel\u2192Send(disabled) \uC804\uD658 (" + Math.round(elapsed / 1e3) + "\uCD08 \uACBD\uACFC)");
            return;
          }
          if (status.busy) {
            if (status.reason === "quota" && status.refreshTime) {
              const parsedDate = new Date(status.refreshTime);
              const now = /* @__PURE__ */ new Date();
              let waitMs = parsedDate.getTime() - now.getTime();
              if (isNaN(waitMs)) {
                this._addLog(`[Ralph] \u26A0 \uD560\uB2F9\uB7C9(Quota) \uC2DC\uAC04 \uD30C\uC2F1 \uC2E4\uD328: ${status.refreshTime} - \uAE30\uBCF8 5\uBD84 \uB300\uAE30\uD569\uB2C8\uB2E4.`, "warn");
                waitMs = 5 * 60 * 1e3;
              } else if (waitMs < 0) {
                waitMs = 60 * 1e3;
              } else {
                waitMs += 1e4;
              }
              await this._enterQuotaPause(waitMs, status.refreshTime, targetWsUrl);
            }
            consecutiveIdleCount = 0;
            everSeenBusy = true;
            previousReason = status.reason;
            if (elapsed % 15e3 < POLL_INTERVAL_MS) {
              this._addLog("[Ralph] \u{1F504} \uC5D0\uC774\uC804\uD2B8 \uC791\uC5C5 \uC911 \u2014 " + (status.reason || "unknown") + " (" + (status.detail || "") + ", " + Math.round(elapsed / 1e3) + "\uCD08 \uACBD\uACFC)");
            }
          } else {
            consecutiveIdleCount++;
            previousReason = null;
            if (consecutiveIdleCount >= IDLE_CONFIRMS_NEEDED) {
              this._addLog("[Ralph] \u2705 \uC5D0\uC774\uC804\uD2B8 \uC644\uB8CC \uAC10\uC9C0 \u2014 \uD65C\uB3D9 \uC9C0\uD45C " + consecutiveIdleCount + "\uD68C \uC5F0\uC18D \uBBF8\uBC1C\uACAC (" + Math.round(elapsed / 1e3) + "\uCD08 \uACBD\uACFC, everBusy=" + everSeenBusy + (status.detail ? ", signal=" + status.detail : "") + ")");
              return;
            }
            this._addLog("[Ralph] \u23F3 \uC5D0\uC774\uC804\uD2B8 \uD65C\uB3D9 \uBBF8\uAC10\uC9C0 (" + consecutiveIdleCount + "/" + IDLE_CONFIRMS_NEEDED + ")");
          }
          await delay(POLL_INTERVAL_MS);
          elapsed += POLL_INTERVAL_MS;
        }
        this._addLog("[Ralph] \u26A0 \uCD5C\uB300 \uB300\uAE30 \uC2DC\uAC04 \uCD08\uACFC (" + MAX_WAIT_MS / 1e3 + "\uCD08) \u2014 \uB2E4\uC74C \uBC18\uBCF5\uC73C\uB85C \uC774\uB3D9", "warn");
      }
      /**
       * 공통 쿼터 일시정지 로직 — 루프를 QUOTA_PAUSED로 전환, 텔레그램 알림, 타이머 대기, RUNNING 복구.
       * 항상 QUOTA_REACHED 또는 QUOTA_PAUSE_CANCELLED 에러를 throw합니다.
       * @param {number} waitMs - 대기 시간 (밀리초)
       * @param {string} refreshTimeLabel - 사람이 읽을 수 있는 리셋 시간 라벨
       * @param {string} [targetWsUrl] - Dismiss 버튼 정리용 CDP 타겟 (선택)
       */
      async _enterQuotaPause(waitMs, refreshTimeLabel, targetWsUrl) {
        if (this.state === LoopState.QUOTA_PAUSED) {
          this._addLog("[Ralph] \u23F8 \uC774\uBBF8 \uD560\uB2F9\uB7C9 \uB300\uAE30 \uC911 \u2014 \uAE30\uC874 \uD0C0\uC774\uBA38 \uB300\uAE30");
          while (this.state === LoopState.QUOTA_PAUSED) {
            await new Promise((r) => setTimeout(r, 3e3));
          }
          if (this.state === LoopState.RUNNING) {
            throw new Error("QUOTA_REACHED");
          }
          throw new Error("QUOTA_PAUSE_CANCELLED");
        }
        const waitMinutes = (waitMs / 6e4).toFixed(1);
        const resumeTimeStr = new Date(Date.now() + waitMs).toLocaleTimeString();
        this._addLog(`[Ralph] \u23F8 \uD560\uB2F9\uB7C9 \uCD08\uACFC \uAC10\uC9C0. \uB8E8\uD504 \uC77C\uC2DC\uC815\uC9C0 \u2192 ${resumeTimeStr} (\uC57D ${waitMinutes}\uBD84 \uD6C4) \uC790\uB3D9 \uC7AC\uAC1C`, "warn");
        vscode2.window.showWarningMessage(t("ralph.quota_warn", { minutes: waitMinutes }));
        if (this.onQuotaExhaustedCallback) {
          try {
            this.onQuotaExhaustedCallback({
              refreshTime: refreshTimeLabel,
              waitMinutes: parseFloat(waitMinutes),
              resumeTime: resumeTimeStr
            });
          } catch (cbErr) {
            this._addLog(`[Ralph] \u26A0 onQuotaExhaustedCallback \uC5D0\uB7EC: ${cbErr.message}`, "warn");
          }
        }
        this.state = LoopState.QUOTA_PAUSED;
        this._notifyStateChange();
        await new Promise((resolve) => {
          this._quotaResumeTimer = setTimeout(() => {
            this._quotaResumeTimer = null;
            resolve();
          }, waitMs);
        });
        if (this.state !== LoopState.QUOTA_PAUSED) {
          this._addLog("[Ralph] \u26A0 Quota \uB300\uAE30 \uC911 \uB8E8\uD504 \uC0C1\uD0DC \uBCC0\uACBD \u2014 \uC7AC\uAC1C \uCDE8\uC18C");
          throw new Error("QUOTA_PAUSE_CANCELLED");
        }
        this.state = LoopState.RUNNING;
        this._notifyStateChange();
        this._addLog(`[Ralph] \u25B6 \uD560\uB2F9\uB7C9 \uAC31\uC2E0 \uB300\uAE30 \uC644\uB8CC. \uC791\uC5C5\uC744 \uC7AC\uC2DC\uB3C4\uD569\uB2C8\uB2E4.`);
        if (this.onQuotaExhaustedCallback) {
          try {
            this.onQuotaExhaustedCallback({ resumed: true });
          } catch (cbErr) {
          }
        }
        if (targetWsUrl) {
          try {
            await this.cdpClient.evaluateOnTarget(targetWsUrl, `
                    var btns = document.querySelectorAll('button');
                    for (var i=0; i<btns.length; i++) {
                        if (btns[i].textContent.includes('Dismiss')) {
                            btns[i].click();
                        }
                    }
                `);
          } catch (e) {
          }
        }
        throw new Error("QUOTA_REACHED");
      }
      /**
       * 에이전트 응답에서 도구 수준 쿼터 에러를 감지합니다.
       * generate_image 등의 도구가 429 RESOURCE_EXHAUSTED를 반환한 경우,
       * 에이전트 응답 텍스트에 해당 에러 패턴이 포함되어 있습니다.
       * 감지 시 _enterQuotaPause를 호출하여 QUOTA_REACHED를 throw합니다.
       * @param {string} [targetWsUrl] - CDP 타겟 WebSocket URL
       */
      async _checkResponseForToolQuota(targetWsUrl) {
        const wsUrl = targetWsUrl || this.cdpClient.getLastAgentTargetWsUrl();
        if (!wsUrl)
          return;
        try {
          const result = await this.cdpClient.evaluateOnTarget(wsUrl, `
                (function() {
                    var text = document.body.innerText || '';
                    var chunk = text.substring(Math.max(0, text.length - 8000));

                    var patterns = [
                        'RESOURCE_EXHAUSTED',
                        'exhausted your capacity',
                        'quota will reset'
                    ];

                    var hit = false;
                    for (var i = 0; i < patterns.length; i++) {
                        if (chunk.indexOf(patterns[i]) !== -1) {
                            hit = true;
                            break;
                        }
                    }

                    if (!hit) return JSON.stringify({ quotaHit: false });

                    var tsMatch = chunk.match(/quotaResetTimeStamp[^0-9]*(\\d{4}-\\d{2}-\\d{2}T[\\d:]+Z)/);
                    var delayMatch = chunk.match(/reset after\\s+([\\dhms.]+)/i);

                    return JSON.stringify({
                        quotaHit: true,
                        resetTimestamp: tsMatch ? tsMatch[1] : null,
                        resetDelay: delayMatch ? delayMatch[1] : null
                    });
                })()
            `, 1e4);
          const val = result && result.result ? result.result.value : "";
          let parsed;
          try {
            parsed = JSON.parse(val);
          } catch (e) {
            return;
          }
          if (!parsed.quotaHit)
            return;
          this._addLog(`[Ralph] \u{1F50D} \uC5D0\uC774\uC804\uD2B8 \uC751\uB2F5\uC5D0\uC11C \uB3C4\uAD6C \uCFFC\uD130 \uC5D0\uB7EC \uAC10\uC9C0 (RESOURCE_EXHAUSTED)`, "warn");
          let waitMs = 30 * 60 * 1e3;
          let refreshLabel = "\uC57D 30\uBD84 \uD6C4";
          if (parsed.resetTimestamp) {
            const resetDate = new Date(parsed.resetTimestamp);
            const now = /* @__PURE__ */ new Date();
            const diff = resetDate.getTime() - now.getTime();
            if (!isNaN(diff) && diff > 0) {
              waitMs = diff + 1e4;
              refreshLabel = parsed.resetTimestamp;
            } else if (!isNaN(diff) && diff <= 0) {
              waitMs = 60 * 1e3;
              refreshLabel = "\uB9AC\uC14B \uC2DC\uAC04 \uACBD\uACFC (1\uBD84 \uD6C4 \uC7AC\uC2DC\uB3C4)";
            }
          } else if (parsed.resetDelay) {
            let ms = 0;
            const h = parsed.resetDelay.match(/(\d+)h/);
            const m = parsed.resetDelay.match(/(\d+)m/);
            const s = parsed.resetDelay.match(/([\d.]+)s/);
            if (h)
              ms += parseInt(h[1]) * 36e5;
            if (m)
              ms += parseInt(m[1]) * 6e4;
            if (s)
              ms += parseFloat(s[1]) * 1e3;
            if (ms > 0) {
              waitMs = ms + 1e4;
              refreshLabel = parsed.resetDelay;
            }
          }
          await this._enterQuotaPause(waitMs, refreshLabel, wsUrl);
        } catch (e) {
          if (e.message === "QUOTA_REACHED" || e.message === "QUOTA_PAUSE_CANCELLED") {
            throw e;
          }
          this._addLog(`[Ralph] \u26A0 \uB3C4\uAD6C \uCFFC\uD130 \uCCB4\uD06C \uC911 \uC5D0\uB7EC (\uBB34\uC2DC): ${e.message}`, "warn");
        }
      }
      /**
       * Detect PRD file changes by comparing task snapshots (before vs after agent execution)
       * @param {Array} tasksBefore - Tasks snapshot before agent ran
       * @param {number} countBefore - Task count before
       * @param {Set<string>} textsBefore - Set of task texts before
       * @param {number} iteration - Current iteration number
       */
      _detectPrdChanges(tasksBefore, countBefore, textsBefore, iteration) {
        const tasksAfter = this.taskManager.parseTasks();
        const countAfter = tasksAfter.length;
        const textsAfter = new Set(tasksAfter.map((t2) => t2.text));
        const added = [];
        for (const text of textsAfter) {
          if (!textsBefore.has(text)) {
            added.push(text);
          }
        }
        const removed = [];
        for (const text of textsBefore) {
          if (!textsAfter.has(text)) {
            const afterTask = tasksAfter.find((t2) => t2.text === text);
            if (!afterTask) {
              removed.push(text);
            }
          }
        }
        if (added.length > 0 || removed.length > 0) {
          const change = {
            iteration,
            added,
            removed,
            countBefore,
            countAfter,
            timestamp: (/* @__PURE__ */ new Date()).toISOString()
          };
          this._prdChanges.push(change);
          if (this._prdChanges.length > this._maxPrdChanges) {
            this._prdChanges.shift();
          }
          this._addLog(`[Ralph] \u{1F4DD} PRD \uBCC0\uACBD \uAC10\uC9C0! (\uBC18\uBCF5 ${iteration})`, "warn");
          if (added.length > 0) {
            this._addLog(`[Ralph]   \u2795 \uCD94\uAC00\uB41C \uD0DC\uC2A4\uD06C (${added.length}\uAC1C):`);
            for (const t2 of added) {
              this._addLog(`[Ralph]      \u2022 ${t2.substring(0, 60)}`);
            }
          }
          if (removed.length > 0) {
            this._addLog(`[Ralph]   \u2796 \uC81C\uAC70\uB41C \uD0DC\uC2A4\uD06C (${removed.length}\uAC1C):`);
            for (const t2 of removed) {
              this._addLog(`[Ralph]      \u2022 ${t2.substring(0, 60)}`);
            }
          }
          const newProgress = this.taskManager.getProgress();
          this._addLog(`[Ralph]   \u{1F4CA} \uD604\uC7AC \uC9C4\uD589: ${newProgress.completed}/${newProgress.total} (\uB0A8\uC740: ${newProgress.remaining})`);
          vscode2.window.showInformationMessage(
            `\u{1F4DD} PRD \uBCC0\uACBD: +${added.length} / -${removed.length} \uD0DC\uC2A4\uD06C (\uBC18\uBCF5 ${iteration})`
          );
        }
      }
      /**
       * Get PRD change history for sidebar display
       * @returns {Array<{iteration: number, added: string[], removed: string[], timestamp: string}>}
       */
      getPrdChanges() {
        return this._prdChanges.slice(-20);
      }
      /**
       * Snapshot image files in the ResultImages/ directory.
       * Returns a Set of absolute file paths for comparison.
       * @param {string} [rootDir] - Root directory to scan (defaults to workspace root)
       * @returns {Set<string>} Set of absolute paths to image files
       */
      _snapshotImageFiles(rootDir) {
        try {
          const wsRoot = rootDir || this.gitManager._workspaceRoot;
          if (!wsRoot)
            return /* @__PURE__ */ new Set();
          const pathMod = require("path");
          const fsMod = require("fs");
          const imageExts = /* @__PURE__ */ new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
          const snapshot = /* @__PURE__ */ new Set();
          const scanDir = (dir) => {
            if (!fsMod.existsSync(dir))
              return;
            try {
              const entries = fsMod.readdirSync(dir, { withFileTypes: true });
              for (const entry of entries) {
                const fullPath = pathMod.join(dir, entry.name);
                if (entry.isDirectory()) {
                  scanDir(fullPath);
                } else if (entry.isFile() && imageExts.has(pathMod.extname(entry.name).toLowerCase())) {
                  snapshot.add(fullPath);
                }
              }
            } catch (_) {
            }
          };
          scanDir(pathMod.join(wsRoot, "ResultImages"));
          return snapshot;
        } catch (err) {
          return /* @__PURE__ */ new Set();
        }
      }
      /**
       * Compare current image files against a previous snapshot to find newly created images.
       * @param {Set<string>} beforeSnapshot - Snapshot taken before task execution
       * @param {string} [rootDir] - Root directory to scan (defaults to workspace root)
       * @returns {string[]} Array of absolute paths to newly created image files
       */
      _getNewImagesSinceSnapshot(beforeSnapshot, rootDir) {
        try {
          const currentSnapshot = this._snapshotImageFiles(rootDir);
          const newImages = [...currentSnapshot].filter((f) => !beforeSnapshot.has(f));
          if (newImages.length > 0) {
            const pathMod = require("path");
            this._addLog(`[Ralph] \u{1F5BC} \uC0DD\uC131\uB41C \uC774\uBBF8\uC9C0 ${newImages.length}\uAC1C \uAC10\uC9C0: ${newImages.map((p) => pathMod.basename(p)).join(", ")}`);
          }
          return newImages;
        } catch (err) {
          this._addLog(`[Ralph] \u26A0 \uC774\uBBF8\uC9C0 \uAC10\uC9C0 \uC2E4\uD328: ${err.message}`, "warn");
          return [];
        }
      }
      /**
       * Parse ImageName from task text and find the corresponding image file in ResultImages/.
       * Task text format: ImageName: `이미지명`
       * @param {string} taskText - Task text containing ImageName
       * @returns {string[]} Array of absolute paths to matching image files
       */
      _findImageByName(taskText) {
        try {
          const match = taskText.match(/ImageName:\s*`([^`]+)`/);
          if (!match)
            return [];
          const imageName = match[1];
          const wsRoot = this.gitManager._workspaceRoot;
          if (!wsRoot)
            return [];
          const pathMod = require("path");
          const fsMod = require("fs");
          const imageExts = [".png", ".jpg", ".jpeg", ".webp", ".gif"];
          const resultDir = pathMod.join(wsRoot, "ResultImages");
          if (!fsMod.existsSync(resultDir))
            return [];
          const found = [];
          for (const ext of imageExts) {
            const filePath = pathMod.join(resultDir, imageName + ext);
            if (fsMod.existsSync(filePath)) {
              found.push(filePath);
            }
          }
          if (found.length > 0) {
            this._addLog(`[Ralph] \u{1F5BC} ImageName '${imageName}' \uC774\uBBF8\uC9C0 ${found.length}\uAC1C \uAC10\uC9C0: ${found.map((p) => pathMod.basename(p)).join(", ")}`);
          }
          return found;
        } catch (err) {
          this._addLog(`[Ralph] \u26A0 ImageName \uAE30\uBC18 \uC774\uBBF8\uC9C0 \uAC10\uC9C0 \uC2E4\uD328: ${err.message}`, "warn");
          return [];
        }
      }
      /**
       * End git session — merge current task branch (if any) and clean up.
       * Branch deletion is controlled by the autoDeleteBranch setting.
       */
      _endGitSession() {
        this.gitManager.cleanupWorktrees();
        const session = this.gitManager.getSessionInfo();
        if (!session.active)
          return;
        const config = vscode2.workspace.getConfiguration("autoAntigravity");
        const autoDeleteBranch = config.get("ralphLoop.autoDeleteBranch", true);
        const autoPush = config.get("ralphLoop.autoPush", false);
        if (session.workBranch) {
          this._addLog(`[Git] \u{1F500} \uC138\uC158 \uC885\uB8CC \u2014 ${session.workBranch} \u2192 ${session.sessionBranch || session.originalBranch} \uBA38\uC9C0...`);
        }
        if (session.sessionBranch) {
          this._addLog(`[Git] \u{1F500} \uC138\uC158 \uBE0C\uB79C\uCE58 ${session.sessionBranch} \u2192 ${session.originalBranch} \uBA38\uC9C0 \uC608\uC815...`);
        }
        const result = this.gitManager.endSession({ autoDeleteBranch, autoPush });
        if (result.success && result.sessionMerged) {
          this._addLog(`[Git] \u2705 \uC138\uC158 \uBE0C\uB79C\uCE58\uAC00 \uC6D0\uBCF8 \uBE0C\uB79C\uCE58(${session.originalBranch})\uC5D0 \uBA38\uC9C0\uB418\uC5C8\uC2B5\uB2C8\uB2E4.`);
          vscode2.window.showInformationMessage(
            `\u2705 Git: ${session.sessionBranch} \u2192 ${session.originalBranch} \uC138\uC158 \uBA38\uC9C0 \uC644\uB8CC`
          );
        } else if (result.success && result.merged) {
          this._addLog("[Git] \u2705 \uC791\uC5C5\uC774 \uBA38\uC9C0\uB418\uC5C8\uC2B5\uB2C8\uB2E4.");
        } else if (result.success && !result.merged) {
          this._addLog("[Git] \u2139 \uBA38\uC9C0\uD560 \uCEE4\uBC0B\uC774 \uC5C6\uC5B4 \uC138\uC158\uB9CC \uC885\uB8CC\uD588\uC2B5\uB2C8\uB2E4.");
        } else {
          this._addLog(`[Git] \u26A0 \uC138\uC158 \uC885\uB8CC \uC911 \uBB38\uC81C: ${result.error}`, "warn");
          vscode2.window.showWarningMessage(
            `\u26A0 Git \uBA38\uC9C0 \uBB38\uC81C: ${result.error}
\uC218\uB3D9\uC73C\uB85C \uD574\uACB0\uC774 \uD544\uC694\uD560 \uC218 \uC788\uC2B5\uB2C8\uB2E4.`
          );
        }
      }
      /**
       * Push current branch to remote immediately.
       * Can be invoked from command palette (autoAntigravity.pushNow).
       */
      async pushNow() {
        const workspaceFolders = vscode2.workspace.workspaceFolders;
        if (!workspaceFolders || workspaceFolders.length === 0) {
          const msg = "\u274C \uC6CC\uD06C\uC2A4\uD398\uC774\uC2A4\uAC00 \uC5F4\uB824 \uC788\uC9C0 \uC54A\uC2B5\uB2C8\uB2E4.";
          this._addLog(`[Git] ${msg}`, "error");
          vscode2.window.showErrorMessage(msg);
          return;
        }
        const workspaceRoot = workspaceFolders[0].uri.fsPath;
        this.gitManager._workspaceRoot = workspaceRoot;
        this._addLog("[Git] \u{1F680} \uC218\uB3D9 Push \uC2E4\uD589 \uC911...");
        const result = this.gitManager.pushToRemote();
        if (result.success) {
          const msg = "\u{1F680} Git Push \uC131\uACF5!";
          this._addLog(`[Git] ${msg}`);
          vscode2.window.showInformationMessage(msg);
        } else {
          const msg = `\u274C Git Push \uC2E4\uD328: ${result.error}`;
          this._addLog(`[Git] ${msg}`, "error");
          vscode2.window.showErrorMessage(msg);
        }
      }
      /**
       * Notify state change for UI updates
       */
      _notifyStateChange() {
        if (this.onStateChange) {
          this.onStateChange(this.state, this.currentIteration);
        }
      }
      // ─── Model Switching (CDP-based) ─────────────────────────────────
      /**
       * Get the currently selected AI model name from the Antigravity chat UI via CDP.
       * Reads the model selector button text in the chat panel header.
       * @returns {Promise<string|null>} Current model name (e.g. "Claude Opus 4.6") or null
       */
      async _getCurrentModel() {
        const delay = (ms) => new Promise((r) => setTimeout(r, ms));
        let targetWsUrl = this.cdpClient.getLastAgentTargetWsUrl();
        if (!targetWsUrl) {
          try {
            const target = await this.cdpClient.findMainTarget(false);
            targetWsUrl = target.webSocketDebuggerUrl;
          } catch (e) {
            this._addLog(`[Ralph] \u26A0 _getCurrentModel: CDP \uD0C0\uAC9F \uC5C6\uC74C \u2014 ${e.message}`, "warn");
            return null;
          }
        }
        try {
          const result = await this.cdpClient.evaluateOnTarget(targetWsUrl, `
                (function() {
                    // Strategy 1: Model selector button with aria-haspopup
                    var selectors = [
                        'button[aria-haspopup="listbox"]',
                        'button[aria-haspopup="menu"]',
                        '.model-selector button',
                        '[class*="model"] button',
                        '[class*="ModelSelector"]',
                        '[data-testid*="model"]'
                    ];
                    for (var i = 0; i < selectors.length; i++) {
                        var els = document.querySelectorAll(selectors[i]);
                        for (var j = 0; j < els.length; j++) {
                            var el = els[j];
                            var text = (el.textContent || '').trim();
                            if (text && (text.toLowerCase().includes('claude') ||
                                         text.toLowerCase().includes('gemini') ||
                                         text.toLowerCase().includes('gpt') ||
                                         text.toLowerCase().includes('opus') ||
                                         text.toLowerCase().includes('sonnet') ||
                                         text.toLowerCase().includes('flash') ||
                                         text.toLowerCase().includes('pro'))) {
                                return JSON.stringify({ model: text, selector: selectors[i] });
                            }
                        }
                    }

                    // Strategy 2: Find any element with model-like text near chat input
                    var allBtns = document.querySelectorAll('button');
                    for (var k = 0; k < allBtns.length; k++) {
                        var btn = allBtns[k];
                        var rect = btn.getBoundingClientRect();
                        if (rect.width === 0 || rect.height === 0) continue;
                        var t = (btn.textContent || '').trim();
                        if (t.length > 3 && t.length < 60 &&
                            (t.toLowerCase().includes('claude') ||
                             t.toLowerCase().includes('gemini') ||
                             t.toLowerCase().includes('opus') ||
                             t.toLowerCase().includes('sonnet') ||
                             t.toLowerCase().includes('flash'))) {
                            return JSON.stringify({ model: t, selector: 'button-scan' });
                        }
                    }

                    return JSON.stringify({ model: null, selector: null });
                })()
            `, 1e4);
          const val = result && result.result ? result.result.value : null;
          if (!val)
            return null;
          try {
            const parsed = JSON.parse(val);
            if (parsed.model) {
              this._addLog(`[Ralph] \u{1F916} \uD604\uC7AC \uBAA8\uB378: ${parsed.model} (via ${parsed.selector})`);
            }
            return parsed.model;
          } catch (e) {
            return null;
          }
        } catch (e) {
          this._addLog(`[Ralph] \u26A0 _getCurrentModel \uC5D0\uB7EC: ${e.message}`, "warn");
          return null;
        }
      }
      /**
       * Switch the AI model in the Antigravity chat UI via CDP.
       * Opens the model selector dropdown and clicks the target model.
       * @param {string} targetModelKeyword - Keyword to match in model name (e.g. "Opus", "Gemini Pro", "Flash")
       * @returns {Promise<boolean>} true if switch succeeded
       */
      async _switchModel(targetModelKeyword) {
        const delay = (ms) => new Promise((r) => setTimeout(r, ms));
        let targetWsUrl = this.cdpClient.getLastAgentTargetWsUrl();
        if (!targetWsUrl) {
          try {
            const target = await this.cdpClient.findMainTarget(false);
            targetWsUrl = target.webSocketDebuggerUrl;
          } catch (e) {
            this._addLog(`[Ralph] \u274C _switchModel: CDP \uD0C0\uAC9F \uC5C6\uC74C \u2014 ${e.message}`, "error");
            return false;
          }
        }
        this._addLog(`[Ralph] \u{1F504} \uBAA8\uB378 \uC804\uD658 \uC2DC\uB3C4: "${targetModelKeyword}"`);
        try {
          const openResult = await this.cdpClient.evaluateOnTarget(targetWsUrl, `
                (function() {
                    var selectors = [
                        'button[aria-haspopup="listbox"]',
                        'button[aria-haspopup="menu"]',
                        '.model-selector button',
                        '[class*="model"] button',
                        '[class*="ModelSelector"]'
                    ];
                    for (var i = 0; i < selectors.length; i++) {
                        var els = document.querySelectorAll(selectors[i]);
                        for (var j = 0; j < els.length; j++) {
                            var el = els[j];
                            var text = (el.textContent || '').trim().toLowerCase();
                            if (text.includes('claude') || text.includes('gemini') ||
                                text.includes('opus') || text.includes('sonnet') ||
                                text.includes('flash') || text.includes('pro') || text.includes('gpt')) {
                                el.click();
                                return JSON.stringify({ clicked: true, text: el.textContent.trim() });
                            }
                        }
                    }
                    // Fallback: scan all buttons
                    var allBtns = document.querySelectorAll('button');
                    for (var k = 0; k < allBtns.length; k++) {
                        var btn = allBtns[k];
                        var rect = btn.getBoundingClientRect();
                        if (rect.width === 0 || rect.height === 0) continue;
                        var t = (btn.textContent || '').trim().toLowerCase();
                        if (t.length > 3 && t.length < 60 &&
                            (t.includes('claude') || t.includes('gemini') ||
                             t.includes('opus') || t.includes('sonnet') || t.includes('flash'))) {
                            btn.click();
                            return JSON.stringify({ clicked: true, text: btn.textContent.trim() });
                        }
                    }
                    return JSON.stringify({ clicked: false });
                })()
            `, 1e4);
          const openVal = openResult && openResult.result ? openResult.result.value : null;
          let opened = false;
          if (openVal) {
            try {
              const p = JSON.parse(openVal);
              opened = p.clicked;
              if (opened) {
                this._addLog(`[Ralph] \u{1F53D} \uBAA8\uB378 \uC140\uB809\uD130 \uC624\uD508: ${p.text}`);
              }
            } catch (e) {
            }
          }
          if (!opened) {
            this._addLog(`[Ralph] \u274C \uBAA8\uB378 \uC140\uB809\uD130\uB97C \uCC3E\uC744 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4`, "error");
            return false;
          }
          await delay(1e3);
          const keyword = targetModelKeyword.toLowerCase();
          const selectResult = await this.cdpClient.evaluateOnTarget(targetWsUrl, `
                (function() {
                    var keyword = ${JSON.stringify(keyword)};
                    var keywords = keyword.split(' ').filter(Boolean);
                    function matchKeys(txt) {
                        for(var w=0; w<keywords.length; w++) {
                            if(!txt.includes(keywords[w])) return false;
                        }
                        return true;
                    }
                    // Search in dropdown/listbox options
                    var optionSelectors = [
                        '[role="option"]',
                        '[role="menuitem"]',
                        '[role="listbox"] > *',
                        '.dropdown-item',
                        '[class*="option"]',
                        '[class*="menu-item"]',
                        '[class*="MenuItem"]'
                    ];
                    for (var i = 0; i < optionSelectors.length; i++) {
                        var opts = document.querySelectorAll(optionSelectors[i]);
                        for (var j = 0; j < opts.length; j++) {
                            var opt = opts[j];
                            var text = (opt.textContent || '').trim().toLowerCase();
                            if (matchKeys(text)) {
                                opt.click();
                                return JSON.stringify({ selected: true, model: opt.textContent.trim(), selector: optionSelectors[i] });
                            }
                        }
                    }
                    // Broader scan: any visible element with matching text
                    var all = document.querySelectorAll('div, span, li, button, a');
                    for (var k = 0; k < all.length; k++) {
                        var el = all[k];
                        var rect = el.getBoundingClientRect();
                        if (rect.width === 0 || rect.height === 0) continue;
                        var t = (el.textContent || '').trim().toLowerCase();
                        // Match only direct text nodes (avoid parent elements with aggregate text)
                        if (el.children.length <= 2 && matchKeys(t) && t.length < 80) {
                            el.click();
                            return JSON.stringify({ selected: true, model: el.textContent.trim(), selector: 'broad-scan' });
                        }
                    }
                    return JSON.stringify({ selected: false });
                })()
            `, 1e4);
          const selVal = selectResult && selectResult.result ? selectResult.result.value : null;
          if (selVal) {
            try {
              const p = JSON.parse(selVal);
              if (p.selected) {
                this._addLog(`[Ralph] \u2705 \uBAA8\uB378 \uC804\uD658 \uC644\uB8CC: ${p.model} (via ${p.selector})`);
                await delay(500);
                return true;
              }
            } catch (e) {
            }
          }
          this._addLog(`[Ralph] \u274C \uB4DC\uB86D\uB2E4\uC6B4\uC5D0\uC11C "${targetModelKeyword}" \uBAA8\uB378\uC744 \uCC3E\uC744 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4`, "error");
          try {
            await this.cdpClient.sendCommand(targetWsUrl, "Input.dispatchKeyEvent", {
              type: "keyDown",
              key: "Escape",
              code: "Escape",
              windowsVirtualKeyCode: 27,
              nativeVirtualKeyCode: 27
            }, 3e3);
          } catch (e) {
          }
          return false;
        } catch (e) {
          this._addLog(`[Ralph] \u274C _switchModel \uC5D0\uB7EC: ${e.message}`, "error");
          return false;
        }
      }
      /**
           * Determine which model to use for verification based on the implementation model.
           * Opus → Gemini Pro (High), Gemini → Opus, Other → Opus
      
      
          /**
           * Extract a useful keyword from a full model name for switching back.
           * e.g. "Claude Opus 4.6 (Thinking)" → "opus"
           * @param {string} modelName - Full model name
           * @returns {string|null}
           */
      _extractModelKeyword(modelName) {
        const name = (modelName || "").toLowerCase();
        if (name.includes("opus"))
          return "opus";
        if (name.includes("sonnet"))
          return "sonnet";
        if (name.includes("flash"))
          return "flash";
        if (name.includes("gemini") && name.includes("pro")) {
          if (name.includes("high"))
            return "gemini pro high";
          if (name.includes("low"))
            return "gemini pro low";
          return "gemini pro";
        }
        if (name.includes("gemini"))
          return "gemini";
        if (name.includes("claude"))
          return "claude";
        const words = modelName.trim().split(/\s+/).slice(0, 2).join(" ");
        return words || null;
      }
      // ─── Code Review Watcher (기본 대화 코드 리뷰 워처) ─────────────────
      /**
       * enableCodeReview 설정이 켜져 있고 Ralph Loop가 IDLE이면 워처 시작.
       * 에이전트가 busy → idle 전환 시 자동으로 코드 리뷰를 실행한다.
       */
      _startCodeReviewWatcherIfEnabled() {
        const config = vscode2.workspace.getConfiguration("autoAntigravity");
        const enabled = config.get("ralphLoop.enableCodeReview", false);
        if (enabled && this.state === LoopState.IDLE) {
          this._startCodeReviewWatcher();
        } else {
          this._stopCodeReviewWatcher();
        }
      }
      /**
       * CDP 폴링 기반 코드 리뷰 워처 시작.
       * 3초 간격으로 에이전트 busy 상태를 폴링하여 busy→idle 전환 시 리뷰 실행.
       */
      _startCodeReviewWatcher() {
        this._stopCodeReviewWatcher();
        this._codeReviewWatcherLastBusy = false;
        this._addLog("[Ralph] \u{1F441} \uCF54\uB4DC \uB9AC\uBDF0 \uC6CC\uCC98 \uC2DC\uC791 (\uAE30\uBCF8 \uB300\uD654 \uAC10\uC2DC)");
        this._codeReviewWatcherTimer = setInterval(async () => {
          await this._pollCodeReviewWatcher();
        }, 3e3);
      }
      /**
       * 코드 리뷰 워처 중지.
       */
      _stopCodeReviewWatcher() {
        if (this._codeReviewWatcherTimer) {
          clearInterval(this._codeReviewWatcherTimer);
          this._codeReviewWatcherTimer = null;
          this._addLog("[Ralph] \u{1F441} \uCF54\uB4DC \uB9AC\uBDF0 \uC6CC\uCC98 \uC911\uC9C0");
        }
      }
      /**
       * 코드 리뷰 워처 폴링 1회 실행.
       * busy→idle 전환 감지 시 runCodeReview() 호출.
       */
      async _pollCodeReviewWatcher() {
        if (this.state !== LoopState.IDLE)
          return;
        if (this._codeReviewRunning)
          return;
        if (this._codeReviewCancelled)
          return;
        try {
          const mainTarget = await this.cdpClient.findMainTarget(false);
          if (!mainTarget || !mainTarget.webSocketDebuggerUrl) {
            this._codeReviewWatcherLastBusy = false;
            return;
          }
          const status = await this.cdpClient.isAgentBusy(mainTarget.webSocketDebuggerUrl);
          const currentBusy = !!status.busy;
          if (this._codeReviewWatcherLastBusy && !currentBusy) {
            this._addLog("[Ralph] \u{1F441} \uC5D0\uC774\uC804\uD2B8 \uB300\uD654 \uC644\uB8CC \uAC10\uC9C0 \u2192 \uCF54\uB4DC \uB9AC\uBDF0 \uC900\uBE44");
            this._codeReviewRunning = true;
            this._codeReviewCancelled = false;
            try {
              const lastResponse = await this._getLastAgentResponse();
              const contextSummary = lastResponse ? lastResponse.substring(0, 500) : null;
              const workspaceFolders = vscode2.workspace.workspaceFolders;
              let hasDiffChanges = false;
              if (workspaceFolders && workspaceFolders.length > 0) {
                this.gitManager._workspaceRoot = this.gitManager._workspaceRoot || workspaceFolders[0].uri.fsPath;
                const diff = this.gitManager.getUncommittedDiffSummary();
                hasDiffChanges = diff.hasChanges;
              }
              if (!contextSummary && !hasDiffChanges) {
                this._addLog("[Ralph] \u{1F441} \uB300\uD654 \uB0B4\uC6A9 \uC218\uC9D1 \uBD88\uAC00 & \uD30C\uC77C \uBCC0\uACBD \uC5C6\uC74C \u2192 \uCF54\uB4DC \uB9AC\uBDF0 \uC2A4\uD0B5");
              } else {
                const reviewContext = contextSummary || "(\uB300\uD654 \uB0B4\uC6A9\uC744 \uAC00\uC838\uC62C \uC218 \uC5C6\uC74C \u2014 \uD30C\uC77C \uBCC0\uACBD \uAE30\uBC18 \uB9AC\uBDF0)";
                this._addLog("[Ralph] \u{1F441} \uCF54\uB4DC \uB9AC\uBDF0 \uC790\uB3D9 \uC2E4\uD589");
                await this.runCodeReview(reviewContext, 0, { isFromWatcher: true });
              }
            } catch (err) {
              if (!this._codeReviewCancelled) {
                this._addLog(`[Ralph] \u274C \uCF54\uB4DC \uB9AC\uBDF0 \uC6CC\uCC98 \uC5D0\uB7EC: ${err.message}`, "error");
              }
            } finally {
              this._codeReviewRunning = false;
              this._codeReviewCancelled = false;
              this._codeReviewWatcherLastBusy = false;
            }
          }
          this._codeReviewWatcherLastBusy = currentBusy;
        } catch (e) {
          this._codeReviewWatcherLastBusy = false;
        }
      }
      // ─── Code Review (코드 리뷰) ──────────────────────────────────────
      /**
       * Build a code review prompt.
       * 항상 이전 대화 내용(또는 작업 내용)을 기반으로 리뷰 프롬프트를 생성한다.
       * 변경된 파일이 있으면 파일 목록과 diff 통계도 포함.
       *
       * @param {string} taskText - 이전 대화 요약 또는 완료된 작업 설명
       * @param {number} iteration - Current iteration number
       * @param {{ hasChanges?: boolean, changedFiles?: string[], diffStat?: string }} [context]
       * @returns {string} Code review prompt
       */
      _buildCodeReviewPrompt(taskText, iteration, context = {}) {
        const { hasChanges = false, changedFiles = [], diffStat = "" } = context;
        let prompt = `\uB2F9\uC2E0\uC740 \uCF54\uB4DC \uB9AC\uBDF0\uC5B4\uC785\uB2C8\uB2E4. \uC544\uB798 \uB0B4\uC6A9\uC744 \uAE30\uBC18\uC73C\uB85C \uCF54\uB4DC \uB9AC\uBDF0\uB97C \uC218\uD589\uD574\uC8FC\uC138\uC694.

`;
        prompt += `**\uC911\uC694 \uADDC\uCE59:**
`;
        prompt += `- \uD30C\uC77C \uC2DC\uC2A4\uD15C\uC744 \uD0D0\uC0C9\uD558\uAC70\uB098 \uB514\uB809\uD1A0\uB9AC\uB97C \uC870\uD68C\uD558\uC9C0 \uB9C8\uC138\uC694.
`;
        prompt += `- \uC544\uB798 \uC81C\uACF5\uB41C \uC815\uBCF4\uB9CC\uC73C\uB85C \uB9AC\uBDF0\uB97C \uC791\uC131\uD558\uC138\uC694.
`;
        prompt += `- \uC0C8\uB85C\uC6B4 \uB300\uD654\uB85C \uC2DC\uC791\uB418\uC5C8\uC73C\uBBC0\uB85C \uC774\uC804 \uB300\uD654 \uCEE8\uD14D\uC2A4\uD2B8\uB294 \uC5C6\uC2B5\uB2C8\uB2E4.

`;
        prompt += `---

`;
        prompt += `## Iteration ${iteration} \uC791\uC5C5 \uC694\uC57D
${taskText}

`;
        if (hasChanges) {
          prompt += `## \uBCC0\uACBD\uB41C \uD30C\uC77C (${changedFiles.length}\uAC1C)
`;
          for (const f of changedFiles.slice(0, 20)) {
            prompt += `- \`${f}\`
`;
          }
          if (changedFiles.length > 20) {
            prompt += `- ... \uC678 ${changedFiles.length - 20}\uAC1C
`;
          }
          prompt += `
`;
          if (diffStat) {
            prompt += `## Git Diff \uD1B5\uACC4
\`\`\`
${diffStat}
\`\`\`

`;
          }
          prompt += `## \uB9AC\uBDF0 \uC694\uCCAD
`;
          prompt += `\uC704 \uBCC0\uACBD \uD30C\uC77C\uB4E4\uC758 **Git diff** (\`git diff HEAD\`)\uB97C \uD655\uC778\uD558\uC5EC \uCF54\uB4DC \uBCC0\uACBD \uB0B4\uC5ED\uC744 \uB9AC\uBDF0\uD574\uC8FC\uC138\uC694.

`;
        } else {
          prompt += `## \uB9AC\uBDF0 \uC694\uCCAD
`;
          prompt += `\uD30C\uC77C \uBCC0\uACBD\uC740 \uC5C6\uC5C8\uC2B5\uB2C8\uB2E4.
`;
          prompt += `\uC704 \uC791\uC5C5 \uC694\uC57D \uB0B4\uC6A9\uC744 \uAE30\uBC18\uC73C\uB85C \uC5D0\uC774\uC804\uD2B8\uC758 \uC751\uB2F5 \uD488\uC9C8\uC744 \uD3C9\uAC00\uD574\uC8FC\uC138\uC694.

`;
        }
        prompt += `### \uD655\uC778 \uC0AC\uD56D
`;
        if (hasChanges) {
          prompt += `1. **\uCF54\uB4DC \uD488\uC9C8**: \uAC00\uB3C5\uC131, \uBA85\uBA85 \uADDC\uCE59, \uCF54\uB4DC \uAD6C\uC870
`;
          prompt += `2. **\uBC84\uADF8 \uAC00\uB2A5\uC131**: null \uCC38\uC870, \uACBD\uACC4 \uC870\uAC74, \uC5D0\uB7EC \uD578\uB4E4\uB9C1
`;
          prompt += `3. **\uC131\uB2A5**: \uBD88\uD544\uC694\uD55C \uB8E8\uD504, \uBA54\uBAA8\uB9AC \uB204\uC218, \uCD5C\uC801\uD654 \uAE30\uD68C
`;
          prompt += `4. **\uBCF4\uC548**: \uC785\uB825 \uAC80\uC99D, \uC778\uC81D\uC158 \uCDE8\uC57D\uC810
`;
          prompt += `5. **\uAC1C\uC120 \uC81C\uC548**: \uB9AC\uD329\uD130\uB9C1 \uAE30\uD68C, \uB354 \uB098\uC740 \uD328\uD134 \uC81C\uC548

`;
        } else {
          prompt += `1. **\uC751\uB2F5 \uC815\uD655\uC131**: \uC5D0\uC774\uC804\uD2B8\uC758 \uB2F5\uBCC0\uC774 \uC815\uD655\uD55C\uC9C0
`;
          prompt += `2. **\uC720\uC6A9\uC131**: \uC2E4\uC6A9\uC801\uC774\uACE0 \uB3C4\uC6C0\uC774 \uB418\uB294 \uC751\uB2F5\uC778\uC9C0
`;
          prompt += `3. **\uC644\uC804\uC131**: \uC694\uCCAD\uC5D0 \uB300\uD574 \uBE60\uC9C4 \uBD80\uBD84\uC740 \uC5C6\uB294\uC9C0

`;
        }
        prompt += `\uB9AC\uBDF0 \uACB0\uACFC\uB97C \uAD6C\uCCB4\uC801\uC774\uACE0 \uC2E4\uD589 \uAC00\uB2A5\uD55C \uD53C\uB4DC\uBC31\uC73C\uB85C \uC81C\uACF5\uD574\uC8FC\uC138\uC694.
`;
        prompt += `\uC2EC\uAC01\uD55C \uBB38\uC81C\uAC00 \uC788\uC73C\uBA74 \u26A0 \uC544\uC774\uCF58\uC73C\uB85C \uD45C\uC2DC\uD558\uACE0, \uACBD\uBBF8\uD55C \uC81C\uC548\uC740 \u{1F4A1}\uB85C \uD45C\uC2DC\uD574\uC8FC\uC138\uC694.
`;
        return prompt;
      }
      /**
       * Run a standalone task (from sidebar task queue) with full pipeline:
       * 1. Send /write-prd prompt to agent
       * 2. Wait for agent completion
       * 3. Run verification (if enabled)
       * 4. Run code review (if enabled)
       * @param {string} taskText - Task description from the sidebar input
       * @returns {Promise<void>}
       */
      async runStandaloneTask(taskText) {
        const config = vscode2.workspace.getConfiguration("autoAntigravity");
        this._stopCodeReviewWatcher();
        this._addLog(`[Ralph] \u{1F680} \u2550\u2550\u2550 \uB3C5\uB9BD \uC791\uC5C5 \uC2DC\uC791 \u2550\u2550\u2550`);
        this._addLog(`[Ralph] \u{1F4CB} \uC791\uC5C5: ${taskText.substring(0, 100)}`);
        try {
          const prompt = `/write-prd ${taskText}`;
          this._addLog("[Ralph] \u{1F4E4} \uC5D0\uC774\uC804\uD2B8\uC5D0 \uD504\uB86C\uD504\uD2B8 \uC804\uC1A1 \uC911...");
          await this._sendToAgent(prompt);
          this._addLog("[Ralph] \u2705 \uC5D0\uC774\uC804\uD2B8\uC5D0 \uD504\uB86C\uD504\uD2B8 \uC804\uC1A1 \uC644\uB8CC");
          this._addLog("[Ralph] \u23F3 \uC5D0\uC774\uC804\uD2B8 \uC791\uC5C5 \uC644\uB8CC \uB300\uAE30...");
          await this._waitForAgentCompletion();
          this._addLog("[Ralph] \u2705 \uC5D0\uC774\uC804\uD2B8 \uC791\uC5C5 \uC644\uB8CC");
          const enableCodeReview = config.get("ralphLoop.enableCodeReview", false);
          if (enableCodeReview) {
            await this.runCodeReview(taskText, 0);
          }
          this._addLog(`[Ralph] \u{1F680} \u2550\u2550\u2550 \uB3C5\uB9BD \uC791\uC5C5 \uC644\uB8CC \u2550\u2550\u2550`);
        } finally {
          this._startCodeReviewWatcherIfEnabled();
        }
      }
      /**
       * Run code review stage using the configured model.
       * Can be called independently (from sidebar) or from Ralph Loop.
       *
       * 항상 이전 대화 내용을 기반으로 리뷰를 수행한다.
       * 변경된 파일이 있으면 diff 정보도 포함.
       * 취소 시(_codeReviewCancelled) 즉시 중단하고 원래 모델로 복원.
       *
       * @param {string} taskText - The task that was completed (or conversation summary for watcher)
       * @param {number} [iteration=0] - Current iteration number
       * @param {{ isFromWatcher?: boolean }} [options] - Additional options
       * @returns {Promise<void>}
       */
      async runCodeReview(taskText, iteration = 0, options = {}) {
        const delay = (ms) => new Promise((r) => setTimeout(r, ms));
        const { isFromWatcher = false } = options;
        this._addLog("[Ralph] \u{1F4DD} \u2550\u2550\u2550 \uCF54\uB4DC \uB9AC\uBDF0 \uC2DC\uC791 \u2550\u2550\u2550");
        this._codeReviewRunning = true;
        const workspaceFolders = vscode2.workspace.workspaceFolders;
        let diffSummary = { hasChanges: false, changedFiles: [], diffStat: "" };
        if (workspaceFolders && workspaceFolders.length > 0) {
          this.gitManager._workspaceRoot = this.gitManager._workspaceRoot || workspaceFolders[0].uri.fsPath;
          diffSummary = this.gitManager.getUncommittedDiffSummary();
        }
        if (diffSummary.hasChanges) {
          this._addLog(`[Ralph] \u{1F4CA} \uBCC0\uACBD \uD30C\uC77C ${diffSummary.changedFiles.length}\uAC1C \uAC10\uC9C0`);
        } else {
          this._addLog("[Ralph] \u{1F4CA} \uBCC0\uACBD\uB41C \uD30C\uC77C \uC5C6\uC74C \u2014 \uC774\uC804 \uB300\uD654 \uB0B4\uC6A9 \uAE30\uBC18\uC73C\uB85C \uB9AC\uBDF0 \uC9C4\uD589");
        }
        if (this._codeReviewCancelled) {
          this._addLog("[Ralph] \u26A0 \uCF54\uB4DC \uB9AC\uBDF0 \uCDE8\uC18C\uB428");
          this._addLog("[Ralph] \u{1F4DD} \u2550\u2550\u2550 \uCF54\uB4DC \uB9AC\uBDF0 \uC644\uB8CC (\uCDE8\uC18C) \u2550\u2550\u2550");
          return;
        }
        const originalModel = await this._getCurrentModel();
        this._addLog(`[Ralph] \u{1F4CC} \uD604\uC7AC \uBAA8\uB378: ${originalModel || "\uC54C \uC218 \uC5C6\uC74C"}`);
        const codeReviewModel = vscode2.workspace.getConfiguration("autoAntigravity").get("codeReview.model", "flash");
        this._addLog(`[Ralph] \u{1F504} \uCF54\uB4DC \uB9AC\uBDF0 \uBAA8\uB378: ${codeReviewModel}`);
        const switched = await this._switchModel(codeReviewModel);
        if (!switched) {
          this._addLog(`[Ralph] \u26A0 ${codeReviewModel} \uBAA8\uB378 \uC804\uD658 \uC2E4\uD328 \u2014 \uD604\uC7AC \uBAA8\uB378\uB85C \uB9AC\uBDF0 \uC9C4\uD589`, "warn");
        }
        await delay(1e3);
        try {
          if (this._codeReviewCancelled) {
            this._addLog("[Ralph] \u26A0 \uCF54\uB4DC \uB9AC\uBDF0 \uCDE8\uC18C\uB428");
            return;
          }
          const promptContext = {
            hasChanges: diffSummary.hasChanges,
            changedFiles: diffSummary.changedFiles,
            diffStat: diffSummary.diffStat
          };
          const prompt = this._buildCodeReviewPrompt(taskText, iteration, promptContext);
          this._addLog("[Ralph] \u{1F4E4} \uCF54\uB4DC \uB9AC\uBDF0 \uD504\uB86C\uD504\uD2B8 \uC804\uC1A1 \uC911...");
          await this._sendToAgent(prompt);
          this._addLog("[Ralph] \u2705 \uCF54\uB4DC \uB9AC\uBDF0 \uD504\uB86C\uD504\uD2B8 \uC804\uC1A1 \uC644\uB8CC");
          if (this._codeReviewCancelled) {
            this._addLog("[Ralph] \u26A0 \uCF54\uB4DC \uB9AC\uBDF0 \uCDE8\uC18C\uB428 \u2014 \uC5D0\uC774\uC804\uD2B8 \uC751\uB2F5 \uB300\uAE30 \uAC74\uB108\uB700");
            return;
          }
          this._addLog("[Ralph] \u23F3 \uCF54\uB4DC \uB9AC\uBDF0 \uC5D0\uC774\uC804\uD2B8 \uC791\uC5C5 \uC644\uB8CC \uB300\uAE30...");
          await this._waitForAgentCompletion();
          this._addLog("[Ralph] \u2705 \uCF54\uB4DC \uB9AC\uBDF0 \uC5D0\uC774\uC804\uD2B8 \uC791\uC5C5 \uC644\uB8CC");
        } finally {
          if (originalModel && switched) {
            const restoreKeyword = this._extractModelKeyword(originalModel);
            if (restoreKeyword) {
              this._addLog(`[Ralph] \u{1F504} \uC6D0\uB798 \uBAA8\uB378\uB85C \uBCF5\uC6D0: ${restoreKeyword}`);
              try {
                await this._switchModel(restoreKeyword);
                await delay(500);
              } catch (e) {
                this._addLog(`[Ralph] \u26A0 \uBAA8\uB378 \uBCF5\uC6D0 \uC2E4\uD328: ${e.message}`, "warn");
              }
            }
          }
          this._codeReviewRunning = false;
          this._addLog("[Ralph] \u{1F4DD} \u2550\u2550\u2550 \uCF54\uB4DC \uB9AC\uBDF0 \uC644\uB8CC \u2550\u2550\u2550");
        }
      }
    };
    module2.exports = { RalphLoopManager, LoopState };
  }
});

// src/ralph/RalphSidebarHtml.js
var require_RalphSidebarHtml = __commonJS({
  "src/ralph/RalphSidebarHtml.js"(exports2, module2) {
    "use strict";
    var crypto = require("crypto");
    var translations = {
      en: {
        update_available: "\u{1F195} Update Available",
        update_now: "\u2B06 Update Now",
        error_occurred: "\u274C Error Occurred",
        on_auto_accept: "ON - Auto Accept Active",
        off: "Auto Accept OFF",
        idle: "IDLE",
        running: "RUNNING",
        quota_paused: "QUOTA PAUSED",
        stopping: "STOPPING...",
        current_iteration: "Current Iteration",
        start: "\u25B6 Start",
        stop: "\u23F9 Stop",
        task_queue: "\u{1F4EC} Task Queue",
        task_placeholder: "Enter next task...",
        enqueue_task: "\u{1F4E5} Enqueue Task",
        start_task: "\u{1F680} Start Task",
        no_queued_tasks: "No queued tasks",
        task_file: "\u{1F4CB} Task File",
        not_selected: "Not selected",
        sample_prd: "\u{1F4DD} Generate Sample PRD",
        prd_changes: "\u{1F4DD} PRD Changes",
        live_logs: "\u{1F4DC} Live Logs",
        no_logs: "No logs yet",
        ai_quota: "\u{1F50B} AI Quota",
        refresh: "\u{1F504}",
        connecting: "Connecting...",
        loading_data: "Loading data...",
        no_models: "No models in use",
        reset_calc: "\u23F1 Reset: calculating...",
        reset_done: "\u23F1 Reset complete (waiting info)",
        reset_eta: "\u23F1 Reset in %h h %m m",
        tg_connect: "\u{1F4E1} Connect Telegram",
        tg_disconnect: "\u{1F4E1} Disconnect Telegram",
        tg_detail: "\u{1F4EC} Get Detailed Notifications",
        save: "\u{1F4BE} Save",
        settings: "\u2699 Settings",
        max_iter: "Max Iterations",
        iter_delay: "Iteration Delay (sec)",
        allow_prd_mod: "Allow PRD Modification",
        auto_start: "\u{1F680} Auto-start on PRD change",
        auto_commit: "\u{1F33F} Git Auto Commit (branch & merge)",
        auto_del_branch: "\u{1F5D1} Auto Delete Branch (after merge)",
        code_review: "\u{1F4DD} Enable Code Review",
        auto_push: "\u{1F680} Auto Push (on session end)",
        auto_install: "\u2B06 Auto Install Updates",
        check_updates: "\u{1F50D} Check Updates",
        no_git_cred: "\u26A0 No Git Credentials - auto update disabled.",
        write_prd_ws: "\u{1F4CB} write-prd (Workspace)",
        consecutive_errors: "%err (Consecutive %cnt)",
        tasks_progress: "%completed / %total tasks (%pct%)",
        update_to: "v%old -> v%new",
        update_btn: "\u2B06 Update v%version",
        media_attached: " \u{1F4CE}%cnt",
        iteration_log: "Iteration %iter",
        added_log: "+%add",
        removed_log: "-%rem",
        ralph_loop_section: "\u{1F504} Ralph Loop",
        code_review_section: "\u{1F4DD} Code Review",
        code_review_model_label: "Review Model"
      },
      ko: {
        update_available: "\u{1F195} \uC5C5\uB370\uC774\uD2B8 \uAC00\uB2A5",
        update_now: "\u2B06 \uC9C0\uAE08 \uC5C5\uB370\uC774\uD2B8",
        error_occurred: "\u274C \uC624\uB958 \uBC1C\uC0DD",
        on_auto_accept: "ON \u2014 \uC790\uB3D9 \uC218\uB77D \uD65C\uC131",
        off: "\uC790\uB3D9 \uC218\uB77D OFF",
        idle: "\uB300\uAE30 \uC911 (IDLE)",
        running: "\uC2E4\uD589 \uC911 (RUNNING)",
        quota_paused: "\uD560\uB2F9\uB7C9 \uC77C\uC2DC\uC815\uC9C0",
        stopping: "\uC815\uC9C0 \uC911...",
        current_iteration: "\uD604\uC7AC \uBC18\uBCF5",
        start: "\u25B6 \uC2DC\uC791",
        stop: "\u23F9 \uC815\uC9C0",
        task_queue: "\u{1F4EC} \uC791\uC5C5 \uB300\uAE30\uC5F4",
        task_placeholder: "\uB2E4\uC74C \uC791\uC5C5 \uB0B4\uC6A9\uC744 \uC785\uB825\uD558\uC138\uC694...",
        enqueue_task: "\u{1F4E5} \uB300\uAE30\uC5F4 \uCD94\uAC00",
        start_task: "\u{1F680} \uC791\uC5C5 \uC2DC\uC791",
        no_queued_tasks: "\uC608\uC57D\uB41C \uC791\uC5C5\uC774 \uC5C6\uC2B5\uB2C8\uB2E4",
        task_file: "\u{1F4CB} \uC791\uC5C5 \uD30C\uC77C",
        not_selected: "\uC120\uD0DD\uB418\uC9C0 \uC54A\uC74C",
        sample_prd: "\u{1F4DD} \uC0D8\uD50C PRD \uC0DD\uC131",
        prd_changes: "\u{1F4DD} PRD \uBCC0\uACBD\uC0AC\uD56D",
        live_logs: "\u{1F4DC} \uC2E4\uC2DC\uAC04 \uB85C\uADF8",
        no_logs: "\uC544\uC9C1 \uB85C\uADF8\uAC00 \uC5C6\uC2B5\uB2C8\uB2E4",
        ai_quota: "\u{1F50B} AI \uD560\uB2F9\uB7C9",
        refresh: "\u{1F504}",
        connecting: "\uC5F0\uACB0 \uC911...",
        loading_data: "\uB370\uC774\uD130 \uBD88\uB7EC\uC624\uB294 \uC911...",
        no_models: "\uC0AC\uC6A9 \uC911\uC778 \uBAA8\uB378 \uC5C6\uC74C",
        reset_calc: "\u23F1 \uB9AC\uC14B: \uACC4\uC0B0 \uC911...",
        reset_done: "\u23F1 \uB9AC\uC14B \uC644\uB8CC (\uAC31\uC2E0 \uB300\uAE30)",
        reset_eta: "\u23F1 \uB9AC\uC14B\uAE4C\uC9C0 %h\uC2DC\uAC04 %m\uBD84",
        tg_connect: "\u{1F4E1} Telegram \uC5F0\uACB0",
        tg_disconnect: "\u{1F4E1} Telegram \uC5F0\uACB0 \uD574\uC81C",
        tg_detail: "\u{1F4EC} \uC0C1\uC138 \uC54C\uB9BC \uBC1B\uAE30",
        save: "\u{1F4BE} \uC800\uC7A5",
        settings: "\u2699 \uC124\uC815",
        max_iter: "\uCD5C\uB300 \uBC18\uBCF5 \uD69F\uC218",
        iter_delay: "\uBC18\uBCF5 \uC9C0\uC5F0(\uCD08)",
        allow_prd_mod: "PRD \uBCC0\uACBD \uD5C8\uC6A9",
        auto_start: "\u{1F680} PRD \uC218\uC815 \uC2DC \uC790\uB3D9 \uC2DC\uC791",
        auto_commit: "\u{1F33F} Git \uC790\uB3D9 \uCEE4\uBC0B (\uBE0C\uB79C\uCE58 \uBC0F \uBCD1\uD569)",
        auto_del_branch: "\u{1F5D1} \uC790\uB3D9 \uBE0C\uB79C\uCE58 \uC0AD\uC81C (\uBCD1\uD569 \uD6C4)",
        code_review: "\u{1F4DD} \uCF54\uB4DC \uB9AC\uBDF0 \uD65C\uC131\uD654",
        auto_push: "\u{1F680} \uC790\uB3D9 Push (\uC138\uC158 \uC885\uB8CC \uC2DC)",
        auto_install: "\u2B06 \uC790\uB3D9 \uC5C5\uB370\uC774\uD2B8 \uC124\uCE58",
        check_updates: "\u{1F50D} \uC5C5\uB370\uC774\uD2B8 \uD655\uC778",
        no_git_cred: "\u26A0 Git \uAD8C\uD55C \uC5C6\uC74C \u2014 \uC790\uB3D9 \uC5C5\uB370\uC774\uD2B8 \uBE44\uD65C\uC131\uD654",
        write_prd_ws: "\u{1F4CB} write-prd (\uC6CC\uD06C\uC2A4\uD398\uC774\uC2A4)",
        consecutive_errors: "%err (\uC5F0\uC18D %cnt\uD68C)",
        tasks_progress: "%completed / %total \uC791\uC5C5 (%pct%)",
        update_to: "v%old \u2192 v%new",
        update_btn: "\u2B06 v%version \uC5C5\uB370\uC774\uD2B8",
        media_attached: ' <span style="opacity:0.6;" title="\uCCA8\uBD80 \uBBF8\uB514\uC5B4 %cnt\uAC1C">\u{1F4CE}%cnt</span>',
        iteration_log: "\uBC18\uBCF5 %iter",
        added_log: "+%add",
        removed_log: "-%rem",
        ralph_loop_section: "\u{1F504} Ralph Loop",
        code_review_section: "\u{1F4DD} \uCF54\uB4DC \uB9AC\uBDF0",
        code_review_model_label: "\uB9AC\uBDF0 \uBAA8\uB378"
      },
      ja: {
        update_available: "\u{1F195} \u30A2\u30C3\u30D7\u30C7\u30FC\u30C8\u5229\u7528\u53EF\u80FD",
        update_now: "\u2B06 \u4ECA\u3059\u3050\u30A2\u30C3\u30D7\u30C7\u30FC\u30C8",
        error_occurred: "\u274C \u30A8\u30E9\u30FC\u767A\u751F",
        on_auto_accept: "ON \u2014 \u81EA\u52D5\u627F\u8A8D\u30A2\u30AF\u30C6\u30A3\u30D6",
        off: "\u81EA\u52D5\u627F\u8A8D OFF",
        idle: "IDLE",
        running: "RUNNING",
        quota_paused: "QUOTA PAUSED",
        stopping: "STOPPING...",
        current_iteration: "\u73FE\u5728\u306E\u53CD\u5FA9",
        start: "\u25B6 \u958B\u59CB",
        stop: "\u23F9 \u505C\u6B62",
        task_queue: "\u{1F4EC} \u30BF\u30B9\u30AF\u30AD\u30E5\u30FC",
        task_placeholder: "\u6B21\u306E\u30BF\u30B9\u30AF\u3092\u5165\u529B...",
        enqueue_task: "\u{1F4E5} \u30BF\u30B9\u30AF\u3092\u4E88\u7D04",
        start_task: "\u{1F680} \u30BF\u30B9\u30AF\u958B\u59CB",
        no_queued_tasks: "\u4E88\u7D04\u6E08\u307F\u30BF\u30B9\u30AF\u306A\u3057",
        task_file: "\u{1F4CB} \u30BF\u30B9\u30AF\u30D5\u30A1\u30A4\u30EB",
        not_selected: "\u672A\u9078\u629E",
        sample_prd: "\u{1F4DD} \u30B5\u30F3\u30D7\u30EBPRD\u751F\u6210",
        prd_changes: "\u{1F4DD} PRD\u5909\u66F4\u5C65\u6B74",
        live_logs: "\u{1F4DC} \u30E9\u30A4\u30D6\u30ED\u30B0",
        no_logs: "\u307E\u3060\u30ED\u30B0\u304C\u3042\u308A\u307E\u305B\u3093",
        ai_quota: "\u{1F50B} AI \u30AF\u30A9\u30FC\u30BF",
        refresh: "\u{1F504}",
        connecting: "\u63A5\u7D9A\u4E2D...",
        loading_data: "\u30C7\u30FC\u30BF\u8AAD\u8FBC\u4E2D...",
        no_models: "\u4F7F\u7528\u4E2D\u306E\u30E2\u30C7\u30EB\u306A\u3057",
        reset_calc: "\u23F1 \u30EA\u30BB\u30C3\u30C8: \u8A08\u7B97\u4E2D...",
        reset_done: "\u23F1 \u30EA\u30BB\u30C3\u30C8\u5B8C\u4E86 (\u66F4\u65B0\u5F85\u3061)",
        reset_eta: "\u23F1 \u30EA\u30BB\u30C3\u30C8\u307E\u3067 %h\u6642\u9593 %m\u5206",
        tg_connect: "\u{1F4E1} Telegram\u63A5\u7D9A",
        tg_disconnect: "\u{1F4E1} Telegram\u5207\u65AD",
        tg_detail: "\u{1F4EC} \u8A73\u7D30\u901A\u77E5\u3092\u53D7\u3051\u53D6\u308B",
        save: "\u{1F4BE} \u4FDD\u5B58",
        settings: "\u2699 \u8A2D\u5B9A",
        max_iter: "\u6700\u5927\u53CD\u5FA9\u56DE\u6570",
        iter_delay: "\u53CD\u5FA9\u9593\u9694\uFF08\u79D2\uFF09",
        allow_prd_mod: "PRD\u5909\u66F4\u3092\u8A31\u53EF",
        auto_start: "\u{1F680} PRD\u5909\u66F4\u6642\u306B\u81EA\u52D5\u958B\u59CB",
        auto_commit: "\u{1F33F} Git \u81EA\u52D5\u30B3\u30DF\u30C3\u30C8",
        auto_del_branch: "\u{1F5D1} \u81EA\u52D5\u30D6\u30E9\u30F3\u30C1\u524A\u9664",
        code_review: "\u{1F4DD} \u30B3\u30FC\u30C9\u30EC\u30D3\u30E5\u30FC",
        auto_push: "\u{1F680} \u81EA\u52D5Push (\u30BB\u30C3\u30B7\u30E7\u30F3\u7D42\u4E86\u6642)",
        auto_install: "\u2B06 \u81EA\u52D5\u30A2\u30C3\u30D7\u30C7\u30FC\u30C8\u30A4\u30F3\u30B9\u30C8\u30FC\u30EB",
        check_updates: "\u{1F50D} \u30A2\u30C3\u30D7\u30C7\u30FC\u30C8\u78BA\u8A8D",
        no_git_cred: "\u26A0 Git\u6A29\u9650\u306A\u3057 \u2014 \u81EA\u52D5\u30A2\u30C3\u30D7\u30C7\u30FC\u30C8\u7121\u52B9",
        write_prd_ws: "\u{1F4CB} write-prd (Workspace)",
        consecutive_errors: "%err (\u9023\u7D9A%cnt\u56DE)",
        tasks_progress: "%completed / %total \u30BF\u30B9\u30AF (%pct%)",
        update_to: "v%old \u2192 v%new",
        update_btn: "\u2B06 v%version \u30A2\u30C3\u30D7\u30C7\u30FC\u30C8",
        media_attached: " \u{1F4CE}%cnt",
        iteration_log: "\u53CD\u5FA9 %iter",
        added_log: "+%add",
        removed_log: "-%rem",
        ralph_loop_section: "\u{1F504} Ralph Loop",
        code_review_section: "\u{1F4DD} \u30B3\u30FC\u30C9\u30EC\u30D3\u30E5\u30FC",
        code_review_model_label: "\u30EC\u30D3\u30E5\u30FC\u30E2\u30C7\u30EB"
      },
      "zh-cn": {
        update_available: "\u{1F195} \u6709\u53EF\u7528\u66F4\u65B0",
        update_now: "\u2B06 \u7ACB\u5373\u66F4\u65B0",
        error_occurred: "\u274C \u53D1\u751F\u9519\u8BEF",
        on_auto_accept: "ON \u2014 \u81EA\u52A8\u63A5\u53D7\u6FC0\u6D3B",
        off: "\u81EA\u52A8\u63A5\u53D7 OFF",
        idle: "IDLE",
        running: "RUNNING",
        quota_paused: "QUOTA PAUSED",
        stopping: "STOPPING...",
        current_iteration: "\u5F53\u524D\u8FED\u4EE3",
        start: "\u25B6 \u5F00\u59CB",
        stop: "\u23F9 \u505C\u6B62",
        task_queue: "\u{1F4EC} \u4EFB\u52A1\u961F\u5217",
        task_placeholder: "\u8F93\u5165\u4E0B\u4E00\u4E2A\u4EFB\u52A1...",
        enqueue_task: "\u{1F4E5} \u52A0\u5165\u961F\u5217",
        start_task: "\u{1F680} \u5F00\u59CB\u4EFB\u52A1",
        no_queued_tasks: "\u6CA1\u6709\u5DF2\u6392\u961F\u7684\u4EFB\u52A1",
        task_file: "\u{1F4CB} \u4EFB\u52A1\u6587\u4EF6",
        not_selected: "\u672A\u9009\u62E9",
        sample_prd: "\u{1F4DD} \u751F\u6210\u793A\u4F8B PRD",
        prd_changes: "\u{1F4DD} PRD \u4FEE\u6539\u8BB0\u5F55",
        live_logs: "\u{1F4DC} \u5B9E\u65F6\u65E5\u5FD7",
        no_logs: "\u6682\u65E0\u65E5\u5FD7",
        ai_quota: "\u{1F50B} AI \u914D\u989D",
        refresh: "\u{1F504}",
        connecting: "\u8FDE\u63A5\u4E2D...",
        loading_data: "\u6570\u636E\u52A0\u8F7D\u4E2D...",
        no_models: "\u6CA1\u6709\u4F7F\u7528\u4E2D\u7684\u6A21\u578B",
        reset_calc: "\u23F1 \u91CD\u7F6E: \u8BA1\u7B97\u4E2D...",
        reset_done: "\u23F1 \u91CD\u7F6E\u5B8C\u6210 (\u7B49\u5F85\u66F4\u65B0)",
        reset_eta: "\u23F1 \u8DDD\u79BB\u91CD\u7F6E %h \u5C0F\u65F6 %m \u5206\u949F",
        tg_connect: "\u{1F4E1} \u8FDE\u63A5 Telegram",
        tg_disconnect: "\u{1F4E1} \u65AD\u5F00 Telegram",
        tg_detail: "\u{1F4EC} \u63A5\u6536\u8BE6\u7EC6\u901A\u77E5",
        save: "\u{1F4BE} \u4FDD\u5B58",
        settings: "\u2699 \u8BBE\u7F6E",
        max_iter: "\u6700\u5927\u8FED\u4EE3\u6B21\u6570",
        iter_delay: "\u8FED\u4EE3\u95F4\u9694 (\u79D2)",
        allow_prd_mod: "\u5141\u8BB8\u4FEE\u6539 PRD",
        auto_start: "\u{1F680} PRD \u4FEE\u6539\u65F6\u81EA\u52A8\u542F\u52A8",
        auto_commit: "\u{1F33F} \u81EA\u52A8 Git \u63D0\u4EA4",
        auto_del_branch: "\u{1F5D1} \u81EA\u52A8\u5220\u9664\u5206\u652F",
        code_review: "\u{1F4DD} \u4EE3\u7801\u5BA1\u6838",
        auto_push: "\u{1F680} \u4F1A\u8BDD\u7ED3\u675F\u65F6\u81EA\u52A8 Push",
        auto_install: "\u2B06 \u81EA\u52A8\u5B89\u88C5\u66F4\u65B0",
        check_updates: "\u{1F50D} \u68C0\u67E5\u66F4\u65B0",
        no_git_cred: "\u26A0 \u65E0 Git \u51ED\u8BC1 \u2014 \u81EA\u52A8\u66F4\u65B0\u5DF2\u7981\u7528\u3002",
        write_prd_ws: "\u{1F4CB} write-prd (\u5DE5\u4F5C\u533A)",
        consecutive_errors: "%err (\u8FDE\u7EED %cnt \u6B21)",
        tasks_progress: "%completed / %total \u4EFB\u52A1 (%pct%)",
        update_to: "v%old \u2192 v%new",
        update_btn: "\u2B06 \u66F4\u65B0 v%version",
        media_attached: " \u{1F4CE}%cnt",
        iteration_log: "\u8FED\u4EE3 %iter",
        added_log: "+%add",
        removed_log: "-%rem",
        ralph_loop_section: "\u{1F504} Ralph Loop",
        code_review_section: "\u{1F4DD} \u4EE3\u7801\u5BA1\u6838",
        code_review_model_label: "\u5BA1\u6838\u6A21\u578B"
      },
      "zh-tw": {
        update_available: "\u{1F195} \u6709\u53EF\u7528\u66F4\u65B0",
        update_now: "\u2B06 \u7ACB\u5373\u66F4\u65B0",
        error_occurred: "\u274C \u767C\u751F\u932F\u8AA4",
        on_auto_accept: "ON \u2014 \u81EA\u52D5\u63A5\u53D7\u555F\u7528",
        off: "\u81EA\u52D5\u63A5\u53D7 OFF",
        idle: "IDLE",
        running: "RUNNING",
        quota_paused: "QUOTA PAUSED",
        stopping: "STOPPING...",
        current_iteration: "\u7576\u524D\u8FED\u4EE3",
        start: "\u25B6 \u958B\u59CB",
        stop: "\u23F9 \u505C\u6B62",
        task_queue: "\u{1F4EC} \u4EFB\u52D9\u4F47\u5217",
        task_placeholder: "\u8F38\u5165\u4E0B\u4E00\u500B\u4EFB\u52D9...",
        enqueue_task: "\u{1F4E5} \u52A0\u5165\u4F47\u5217",
        start_task: "\u{1F680} \u958B\u59CB\u4EFB\u52D9",
        no_queued_tasks: "\u6C92\u6709\u5DF2\u6392\u968A\u7684\u4EFB\u52D9",
        task_file: "\u{1F4CB} \u4EFB\u52D9\u6587\u4EF6",
        not_selected: "\u672A\u9078\u64C7",
        sample_prd: "\u{1F4DD} \u751F\u6210\u7BC4\u4F8B PRD",
        prd_changes: "\u{1F4DD} PRD \u4FEE\u6539\u8A18\u9304",
        live_logs: "\u{1F4DC} \u5373\u6642\u65E5\u8A8C",
        no_logs: "\u66AB\u7121\u65E5\u8A8C",
        ai_quota: "\u{1F50B} AI \u914D\u984D",
        refresh: "\u{1F504}",
        connecting: "\u9023\u63A5\u4E2D...",
        loading_data: "\u6578\u64DA\u52A0\u8F09\u4E2D...",
        no_models: "\u6C92\u6709\u4F7F\u7528\u4E2D\u7684\u6A21\u578B",
        reset_calc: "\u23F1 \u91CD\u7F6E: \u8A08\u7B97\u4E2D...",
        reset_done: "\u23F1 \u91CD\u7F6E\u5B8C\u6210 (\u7B49\u5F85\u66F4\u65B0)",
        reset_eta: "\u23F1 \u8DDD\u96E2\u91CD\u7F6E %h \u5C0F\u6642 %m \u5206\u9418",
        tg_connect: "\u{1F4E1} \u9023\u63A5 Telegram",
        tg_disconnect: "\u{1F4E1} \u65B7\u958B Telegram",
        tg_detail: "\u{1F4EC} \u63A5\u6536\u8A73\u7D30\u901A\u77E5",
        save: "\u{1F4BE} \u4FDD\u5B58",
        settings: "\u2699 \u8A2D\u7F6E",
        max_iter: "\u6700\u5927\u8FED\u4EE3\u6B21\u6578",
        iter_delay: "\u8FED\u4EE3\u9593\u9694 (\u79D2)",
        allow_prd_mod: "\u5141\u8A31\u4FEE\u6539 PRD",
        auto_start: "\u{1F680} PRD \u4FEE\u6539\u6642\u81EA\u52D5\u555F\u52D5",
        auto_commit: "\u{1F33F} \u81EA\u52D5 Git \u63D0\u4EA4",
        auto_del_branch: "\u{1F5D1} \u81EA\u52D5\u522A\u9664\u5206\u652F",
        code_review: "\u{1F4DD} \u7A0B\u5F0F\u78BC\u5BE9\u67E5",
        auto_push: "\u{1F680} \u6703\u8A71\u7D50\u675F\u6642\u81EA\u52D5 Push",
        auto_install: "\u2B06 \u81EA\u52D5\u5B89\u88DD\u66F4\u65B0",
        check_updates: "\u{1F50D} \u6AA2\u67E5\u66F4\u65B0",
        no_git_cred: "\u26A0 \u7121 Git \u6191\u8B49 \u2014 \u81EA\u52D5\u66F4\u65B0\u5DF2\u505C\u7528\u3002",
        write_prd_ws: "\u{1F4CB} write-prd (\u5DE5\u4F5C\u5340)",
        consecutive_errors: "%err (\u9023\u7E8C %cnt \u6B21)",
        tasks_progress: "%completed / %total \u4EFB\u52D9 (%pct%)",
        update_to: "v%old \u2192 v%new",
        update_btn: "\u2B06 \u66F4\u65B0 v%version",
        media_attached: " \u{1F4CE}%cnt",
        iteration_log: "\u8FED\u4EE3 %iter",
        added_log: "+%add",
        removed_log: "-%rem",
        ralph_loop_section: "\u{1F504} Ralph Loop",
        code_review_section: "\u{1F4DD} \u7A0B\u5F0F\u78BC\u5BE9\u67E5",
        code_review_model_label: "\u5BE9\u67E5\u6A21\u578B"
      },
      es: {
        update_available: "\u{1F195} Actualizaci\xF3n Disponible",
        update_now: "\u2B06 Actualizar Ahora",
        error_occurred: "\u274C Ocurri\xF3 un Error",
        on_auto_accept: "ON - Aceptaci\xF3n Autom\xE1tica",
        off: "Auto Accept OFF",
        idle: "IDLE",
        running: "RUNNING",
        quota_paused: "QUOTA PAUSED",
        stopping: "STOPPING...",
        current_iteration: "Iteraci\xF3n Actual",
        start: "\u25B6 Iniciar",
        stop: "\u23F9 Detener",
        task_queue: "\u{1F4EC} Cola de Tareas",
        task_placeholder: "Ingresa la siguiente tarea...",
        enqueue_task: "\u{1F4E5} Encolar Tarea",
        start_task: "\u{1F680} Iniciar Tarea",
        no_queued_tasks: "No hay tareas encoladas",
        task_file: "\u{1F4CB} Archivo de Tareas",
        not_selected: "No seleccionado",
        sample_prd: "\u{1F4DD} Generar PRD de muestra",
        prd_changes: "\u{1F4DD} Cambios en PRD",
        live_logs: "\u{1F4DC} Registros en Vivo",
        no_logs: "No hay registros a\xFAn",
        ai_quota: "\u{1F50B} Cuota de IA",
        refresh: "\u{1F504}",
        connecting: "Conectando...",
        loading_data: "Cargando datos...",
        no_models: "No hay modelos en uso",
        reset_calc: "\u23F1 Reinicio: calculando...",
        reset_done: "\u23F1 Reinicio completo",
        reset_eta: "\u23F1 Reinicio en %h h %m m",
        tg_connect: "\u{1F4E1} Conectar Telegram",
        tg_disconnect: "\u{1F4E1} Desconectar Telegram",
        tg_detail: "\u{1F4EC} Recibir notificaciones detalladas",
        save: "\u{1F4BE} Guardar",
        settings: "\u2699 Configuraciones",
        max_iter: "M\xE1x Iteraciones",
        iter_delay: "Retraso (seg)",
        allow_prd_mod: "Permitir modificar PRD",
        auto_start: "\u{1F680} Auto-inicio al cambiar PRD",
        auto_commit: "\u{1F33F} Auto Git Commit",
        auto_del_branch: "\u{1F5D1} Auto Eliminar Rama",
        code_review: "\u{1F4DD} Revisi\xF3n de C\xF3digo",
        auto_push: "\u{1F680} Auto Push",
        auto_install: "\u2B06 Instalar actualizaciones auto",
        check_updates: "\u{1F50D} Buscar Actualizaciones",
        no_git_cred: "\u26A0 Sin credenciales de Git.",
        write_prd_ws: "\u{1F4CB} write-prd (Workspace)",
        consecutive_errors: "%err (Consecutivos %cnt)",
        tasks_progress: "%completed / %total tareas (%pct%)",
        update_to: "v%old -> v%new",
        update_btn: "\u2B06 Actualizar v%version",
        media_attached: " \u{1F4CE}%cnt",
        iteration_log: "Iteraci\xF3n %iter",
        added_log: "+%add",
        removed_log: "-%rem",
        ralph_loop_section: "\u{1F504} Ralph Loop",
        code_review_section: "\u{1F4DD} Revisi\xF3n de C\xF3digo",
        code_review_model_label: "Modelo de Revisi\xF3n"
      },
      fr: {
        update_available: "\u{1F195} Mise \xE0 jour disponible",
        update_now: "\u2B06 Mettre \xE0 jour",
        error_occurred: "\u274C Erreur survenue",
        on_auto_accept: "ON - Acceptation Auto",
        off: "Auto Accept OFF",
        idle: "IDLE",
        running: "RUNNING",
        quota_paused: "QUOTA PAUSED",
        stopping: "STOPPING...",
        current_iteration: "It\xE9ration actuelle",
        start: "\u25B6 D\xE9marrer",
        stop: "\u23F9 Arr\xEAter",
        task_queue: "\u{1F4EC} File d'attente",
        task_placeholder: "Entrez la t\xE2che suivante...",
        enqueue_task: "\u{1F4E5} Ajouter \xE0 la file",
        start_task: "\u{1F680} D\xE9marrer la t\xE2che",
        no_queued_tasks: "Aucune t\xE2che en file",
        task_file: "\u{1F4CB} Fichier de t\xE2ches",
        not_selected: "Non s\xE9lectionn\xE9",
        sample_prd: "\u{1F4DD} G\xE9n\xE9rer PRD exemple",
        prd_changes: "\u{1F4DD} Changements PRD",
        live_logs: "\u{1F4DC} Logs en direct",
        no_logs: "Aucun log",
        ai_quota: "\u{1F50B} Quota IA",
        refresh: "\u{1F504}",
        connecting: "Connexion...",
        loading_data: "Chargement...",
        no_models: "Aucun mod\xE8le en cours",
        reset_calc: "\u23F1 R\xE9initialisation: calcul...",
        reset_done: "\u23F1 R\xE9initialisation termin\xE9e",
        reset_eta: "\u23F1 R\xE9initialisation dans %h h %m m",
        tg_connect: "\u{1F4E1} Connecter Telegram",
        tg_disconnect: "\u{1F4E1} D\xE9connecter Telegram",
        tg_detail: "\u{1F4EC} Notifications d\xE9taill\xE9es",
        save: "\u{1F4BE} Enregistrer",
        settings: "\u2699 Param\xE8tres",
        max_iter: "It\xE9rations Max",
        iter_delay: "D\xE9lai (sec)",
        allow_prd_mod: "Autoriser modif PRD",
        auto_start: "\u{1F680} D\xE9marrage auto sur PRD",
        auto_commit: "\u{1F33F} Git Auto Commit",
        auto_del_branch: "\u{1F5D1} Auto Suppression Branche",
        code_review: "\u{1F4DD} Revue de Code",
        auto_push: "\u{1F680} Auto Push",
        auto_install: "\u2B06 Installer MAJ auto",
        check_updates: "\u{1F50D} V\xE9rifier MAJ",
        no_git_cred: "\u26A0 Pas de Git.",
        write_prd_ws: "\u{1F4CB} write-prd (Workspace)",
        consecutive_errors: "%err (%cnt cons\xE9cutives)",
        tasks_progress: "%completed / %total (%pct%)",
        update_to: "v%old -> v%new",
        update_btn: "\u2B06 Mettre \xE0 jour v%version",
        media_attached: " \u{1F4CE}%cnt",
        iteration_log: "It\xE9ration %iter",
        added_log: "+%add",
        removed_log: "-%rem",
        ralph_loop_section: "\u{1F504} Ralph Loop",
        code_review_section: "\u{1F4DD} Revue de Code",
        code_review_model_label: "Mod\xE8le de Revue"
      },
      de: {
        update_available: "\u{1F195} Update verf\xFCgbar",
        update_now: "\u2B06 Jetzt aktualisieren",
        error_occurred: "\u274C Fehler aufgetreten",
        on_auto_accept: "ON - Auto Accept aktiv",
        off: "Auto Accept OFF",
        idle: "IDLE",
        running: "RUNNING",
        quota_paused: "QUOTA PAUSED",
        stopping: "STOPPING...",
        current_iteration: "Aktuelle Iteration",
        start: "\u25B6 Starten",
        stop: "\u23F9 Stoppen",
        task_queue: "\u{1F4EC} Warteschlange",
        task_placeholder: "N\xE4chste Aufgabe...",
        enqueue_task: "\u{1F4E5} Einreihen",
        start_task: "\u{1F680} Starten",
        no_queued_tasks: "Keine Aufgaben",
        task_file: "\u{1F4CB} Aufgabendatei",
        not_selected: "Nicht ausgew\xE4hlt",
        sample_prd: "\u{1F4DD} Beispiel-PRD generieren",
        prd_changes: "\u{1F4DD} PRD-\xC4nderungen",
        live_logs: "\u{1F4DC} Live-Logs",
        no_logs: "Noch keine Logs",
        ai_quota: "\u{1F50B} KI-Kontingent",
        refresh: "\u{1F504}",
        connecting: "Verbinde...",
        loading_data: "Lade Daten...",
        no_models: "Keine Modelle",
        reset_calc: "\u23F1 Reset: Berechne...",
        reset_done: "\u23F1 Reset abgeschlossen",
        reset_eta: "\u23F1 Reset in %h h %m m",
        tg_connect: "\u{1F4E1} Telegram verbinden",
        tg_disconnect: "\u{1F4E1} Telegram trennen",
        tg_detail: "\u{1F4EC} Detaillierte Benachrichtigungen",
        save: "\u{1F4BE} Speichern",
        settings: "\u2699 Einstellungen",
        max_iter: "Max Iterationen",
        iter_delay: "Verz\xF6gerung (Sek)",
        allow_prd_mod: "PRD-\xC4nderung erlauben",
        auto_start: "\u{1F680} Autostart bei PRD",
        auto_commit: "\u{1F33F} Git Auto Commit",
        auto_del_branch: "\u{1F5D1} Auto Branch l\xF6schen",
        code_review: "\u{1F4DD} Code Review",
        auto_push: "\u{1F680} Auto Push",
        auto_install: "\u2B06 Auto-Installation",
        check_updates: "\u{1F50D} Updates pr\xFCfen",
        no_git_cred: "\u26A0 Keine Git-Rechte.",
        write_prd_ws: "\u{1F4CB} write-prd (Workspace)",
        consecutive_errors: "%err (%cnt Mal)",
        tasks_progress: "%completed / %total (%pct%)",
        update_to: "v%old -> v%new",
        update_btn: "\u2B06 Update v%version",
        media_attached: " \u{1F4CE}%cnt",
        iteration_log: "Iteration %iter",
        added_log: "+%add",
        removed_log: "-%rem",
        ralph_loop_section: "\u{1F504} Ralph Loop",
        code_review_section: "\u{1F4DD} Code Review",
        code_review_model_label: "Review-Modell"
      },
      ru: {
        update_available: "\u{1F195} \u0414\u043E\u0441\u0442\u0443\u043F\u043D\u043E \u043E\u0431\u043D\u043E\u0432\u043B\u0435\u043D\u0438\u0435",
        update_now: "\u2B06 \u041E\u0431\u043D\u043E\u0432\u0438\u0442\u044C \u0441\u0435\u0439\u0447\u0430\u0441",
        error_occurred: "\u274C \u041F\u0440\u043E\u0438\u0437\u043E\u0448\u043B\u0430 \u043E\u0448\u0438\u0431\u043A\u0430",
        on_auto_accept: "ON - \u0410\u0432\u0442\u043E-\u043F\u0440\u0438\u043D\u044F\u0442\u0438\u0435",
        off: "Auto Accept OFF",
        idle: "IDLE",
        running: "RUNNING",
        quota_paused: "QUOTA PAUSED",
        stopping: "STOPPING...",
        current_iteration: "\u0422\u0435\u043A\u0443\u0449\u0430\u044F \u0438\u0442\u0435\u0440\u0430\u0446\u0438\u044F",
        start: "\u25B6 \u0421\u0442\u0430\u0440\u0442",
        stop: "\u23F9 \u0421\u0442\u043E\u043F",
        task_queue: "\u{1F4EC} \u041E\u0447\u0435\u0440\u0435\u0434\u044C \u0437\u0430\u0434\u0430\u0447",
        task_placeholder: "\u0412\u0432\u0435\u0434\u0438\u0442\u0435 \u0437\u0430\u0434\u0430\u0447\u0443...",
        enqueue_task: "\u{1F4E5} \u0412 \u043E\u0447\u0435\u0440\u0435\u0434\u044C",
        start_task: "\u{1F680} \u0417\u0430\u043F\u0443\u0441\u043A",
        no_queued_tasks: "\u041D\u0435\u0442 \u0437\u0430\u0434\u0430\u0447 \u0432 \u043E\u0447\u0435\u0440\u0435\u0434\u0438",
        task_file: "\u{1F4CB} \u0424\u0430\u0439\u043B \u0437\u0430\u0434\u0430\u0447",
        not_selected: "\u041D\u0435 \u0432\u044B\u0431\u0440\u0430\u043D",
        sample_prd: "\u{1F4DD} \u0421\u043E\u0437\u0434\u0430\u0442\u044C PRD",
        prd_changes: "\u{1F4DD} \u0418\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u044F PRD",
        live_logs: "\u{1F4DC} \u041B\u043E\u0433\u0438 \u043E\u043D\u043B\u0430\u0439\u043D",
        no_logs: "\u041B\u043E\u0433\u043E\u0432 \u043F\u043E\u043A\u0430 \u043D\u0435\u0442",
        ai_quota: "\u{1F50B} \u041A\u0432\u043E\u0442\u0430 \u0418\u0418",
        refresh: "\u{1F504}",
        connecting: "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435...",
        loading_data: "\u0417\u0430\u0433\u0440\u0443\u0437\u043A\u0430...",
        no_models: "\u041D\u0435\u0442 \u0430\u043A\u0442\u0438\u0432\u043D\u044B\u0445",
        reset_calc: "\u23F1 \u0421\u0431\u0440\u043E\u0441: \u0432\u044B\u0447\u0438\u0441\u043B\u0435\u043D\u0438\u0435...",
        reset_done: "\u23F1 \u0421\u0431\u0440\u043E\u0441 \u0437\u0430\u0432\u0435\u0440\u0448\u0435\u043D",
        reset_eta: "\u23F1 \u0421\u0431\u0440\u043E\u0441 \u0447\u0435\u0440\u0435\u0437 %h \u0447 %m \u043C",
        tg_connect: "\u{1F4E1} \u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C Telegram",
        tg_disconnect: "\u{1F4E1} \u041E\u0442\u043A\u043B\u044E\u0447\u0438\u0442\u044C Telegram",
        tg_detail: "\u{1F4EC} \u0414\u0435\u0442\u0430\u043B\u044C\u043D\u044B\u0435 \u0443\u0432\u0435\u0434\u043E\u043C\u043B\u0435\u043D\u0438\u044F",
        save: "\u{1F4BE} \u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C",
        settings: "\u2699 \u041D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438",
        max_iter: "\u041C\u0430\u043A\u0441 \u0418\u0442\u0435\u0440\u0430\u0446\u0438\u0439",
        iter_delay: "\u0417\u0430\u0434\u0435\u0440\u0436\u043A\u0430 (\u0441\u0435\u043A)",
        allow_prd_mod: "\u0420\u0430\u0437\u0440\u0435\u0448\u0438\u0442\u044C \u0438\u0437\u043C. PRD",
        auto_start: "\u{1F680} \u0410\u0432\u0442\u043E-\u0441\u0442\u0430\u0440\u0442",
        auto_commit: "\u{1F33F} \u0410\u0432\u0442\u043E Commit",
        auto_del_branch: "\u{1F5D1} \u0410\u0432\u0442\u043E \u0443\u0434\u0430\u043B. \u0432\u0435\u0442\u043A\u0443",
        code_review: "\u{1F4DD} \u0420\u0435\u0432\u044C\u044E \u043A\u043E\u0434\u0430",
        auto_push: "\u{1F680} \u0410\u0432\u0442\u043E Push",
        auto_install: "\u2B06 \u0410\u0432\u0442\u043E-\u0443\u0441\u0442\u0430\u043D\u043E\u0432\u043A\u0430 \u043E\u0431\u043D.",
        check_updates: "\u{1F50D} \u041F\u0440\u043E\u0432\u0435\u0440\u0438\u0442\u044C",
        no_git_cred: "\u26A0 \u041D\u0435\u0442 \u0434\u043E\u0441\u0442\u0443\u043F\u043E\u0432 Git.",
        write_prd_ws: "\u{1F4CB} write-prd (Workspace)",
        consecutive_errors: "%err (\u041F\u043E\u0434\u0440\u044F\u0434 %cnt)",
        tasks_progress: "%completed / %total (%pct%)",
        update_to: "v%old -> v%new",
        update_btn: "\u2B06 \u041E\u0431\u043D\u043E\u0432\u0438\u0442\u044C v%version",
        media_attached: " \u{1F4CE}%cnt",
        iteration_log: "\u0418\u0442\u0435\u0440\u0430\u0446\u0438\u044F %iter",
        added_log: "+%add",
        removed_log: "-%rem",
        ralph_loop_section: "\u{1F504} Ralph Loop",
        code_review_section: "\u{1F4DD} \u0420\u0435\u0432\u044C\u044E \u043A\u043E\u0434\u0430",
        code_review_model_label: "\u041C\u043E\u0434\u0435\u043B\u044C \u0440\u0435\u0432\u044C\u044E"
      },
      "pt-br": {
        update_available: "\u{1F195} Atualiza\xE7\xE3o Dispon\xEDvel",
        update_now: "\u2B06 Atualizar Agora",
        error_occurred: "\u274C Ocorreu um Erro",
        on_auto_accept: "ON - Aceite Autom\xE1tico",
        off: "Auto Accept OFF",
        idle: "IDLE",
        running: "RUNNING",
        quota_paused: "QUOTA PAUSED",
        stopping: "STOPPING...",
        current_iteration: "Itera\xE7\xE3o Atual",
        start: "\u25B6 Iniciar",
        stop: "\u23F9 Parar",
        task_queue: "\u{1F4EC} Fila de Tarefas",
        task_placeholder: "Digite a tarefa...",
        enqueue_task: "\u{1F4E5} Adicionar \xE0 Fila",
        start_task: "\u{1F680} Iniciar Tarefa",
        no_queued_tasks: "Sem tarefas na fila",
        task_file: "\u{1F4CB} Arquivo de Tarefas",
        not_selected: "N\xE3o selecionado",
        sample_prd: "\u{1F4DD} Gerar PRD de amostra",
        prd_changes: "\u{1F4DD} Mudan\xE7as PRD",
        live_logs: "\u{1F4DC} Logs ao Vivo",
        no_logs: "Ainda sem logs",
        ai_quota: "\u{1F50B} Cota de IA",
        refresh: "\u{1F504}",
        connecting: "Conectando...",
        loading_data: "Carregando...",
        no_models: "Sem modelos",
        reset_calc: "\u23F1 Reset: calculando...",
        reset_done: "\u23F1 Reset completo",
        reset_eta: "\u23F1 Reset em %h h %m m",
        tg_connect: "\u{1F4E1} Conectar Telegram",
        tg_disconnect: "\u{1F4E1} Desconectar Telegram",
        tg_detail: "\u{1F4EC} Notifica\xE7\xF5es Detalhadas",
        save: "\u{1F4BE} Salvar",
        settings: "\u2699 Configura\xE7\xF5es",
        max_iter: "M\xE1x Itera\xE7\xF5es",
        iter_delay: "Atraso (seg)",
        allow_prd_mod: "Modificar PRD",
        auto_start: "\u{1F680} Auto-start",
        auto_commit: "\u{1F33F} Auto Git Commit",
        auto_del_branch: "\u{1F5D1} Auto Deletar Branch",
        code_review: "\u{1F4DD} Verifica\xE7\xE3o de C\xF3digo",
        auto_push: "\u{1F680} Auto Push",
        auto_install: "\u2B06 Auto Instalar",
        check_updates: "\u{1F50D} Checar updates",
        no_git_cred: "\u26A0 Sem credenciais Git.",
        write_prd_ws: "\u{1F4CB} write-prd (Workspace)",
        consecutive_errors: "%err (%cnt seguidos)",
        tasks_progress: "%completed / %total (%pct%)",
        update_to: "v%old -> v%new",
        update_btn: "\u2B06 Atualizar v%version",
        media_attached: " \u{1F4CE}%cnt",
        iteration_log: "Itera\xE7\xE3o %iter",
        added_log: "+%add",
        removed_log: "-%rem",
        ralph_loop_section: "\u{1F504} Ralph Loop",
        code_review_section: "\u{1F4DD} Verifica\xE7\xE3o de C\xF3digo",
        code_review_model_label: "Modelo de Verifica\xE7\xE3o"
      },
      hi: {
        update_available: "\u{1F195} \u0905\u092A\u0921\u0947\u091F \u0909\u092A\u0932\u092C\u094D\u0927",
        update_now: "\u2B06 \u0905\u092D\u0940 \u0905\u092A\u0921\u0947\u091F \u0915\u0930\u0947\u0902",
        error_occurred: "\u274C \u0924\u094D\u0930\u0941\u091F\u093F \u0939\u0941\u0908",
        on_auto_accept: "ON - \u0911\u091F\u094B \u090F\u0915\u094D\u0938\u0947\u092A\u094D\u091F",
        off: "Auto Accept OFF",
        idle: "IDLE",
        running: "RUNNING",
        quota_paused: "QUOTA PAUSED",
        stopping: "STOPPING...",
        current_iteration: "\u0935\u0930\u094D\u0924\u092E\u093E\u0928 \u092A\u0941\u0928\u0930\u093E\u0935\u0943\u0924\u094D\u0924\u093F",
        start: "\u25B6 \u092A\u094D\u0930\u093E\u0930\u0902\u092D",
        stop: "\u23F9 \u0930\u094B\u0915\u0947\u0902",
        task_queue: "\u{1F4EC} \u0915\u093E\u0930\u094D\u092F \u0915\u0924\u093E\u0930",
        task_placeholder: "\u0915\u093E\u0930\u094D\u092F \u0926\u0930\u094D\u091C \u0915\u0930\u0947\u0902...",
        enqueue_task: "\u{1F4E5} \u0915\u0924\u093E\u0930\u092C\u0926\u094D\u0927 \u0915\u0930\u0947\u0902",
        start_task: "\u{1F680} \u0915\u093E\u0930\u094D\u092F \u0936\u0941\u0930\u0942 \u0915\u0930\u0947\u0902",
        no_queued_tasks: "\u0915\u0924\u093E\u0930 \u092E\u0947\u0902 \u0915\u093E\u0930\u094D\u092F \u0928\u0939\u0940\u0902 \u0939\u0948",
        task_file: "\u{1F4CB} \u0915\u093E\u0930\u094D\u092F \u092B\u093C\u093E\u0907\u0932",
        not_selected: "\u091A\u092F\u0928\u093F\u0924 \u0928\u0939\u0940\u0902",
        sample_prd: "\u{1F4DD} \u092A\u0940\u0906\u0930\u0921\u0940 (PRD) \u092C\u0928\u093E\u090F\u0902",
        prd_changes: "\u{1F4DD} \u092A\u0940\u0906\u0930\u0921\u0940 \u092A\u0930\u093F\u0935\u0930\u094D\u0924\u0928",
        live_logs: "\u{1F4DC} \u0932\u093E\u0907\u0935 \u0932\u0949\u0917",
        no_logs: "\u0915\u094B\u0908 \u0932\u0949\u0917 \u0928\u0939\u0940\u0902",
        ai_quota: "\u{1F50B} \u090F\u0906\u0908 \u0915\u094B\u091F\u093E",
        refresh: "\u{1F504}",
        connecting: "\u091C\u0941\u0921\u093C \u0930\u0939\u093E \u0939\u0948...",
        loading_data: "\u0932\u094B\u0921 \u0939\u094B \u0930\u0939\u093E \u0939\u0948...",
        no_models: "\u0915\u094B\u0908 \u092E\u0949\u0921\u0932 \u0928\u0939\u0940\u0902",
        reset_calc: "\u23F1 \u0930\u0940\u0938\u0947\u091F: \u0917\u0923\u0928\u093E...",
        reset_done: "\u23F1 \u0930\u0940\u0938\u0947\u091F \u092A\u0942\u0930\u094D\u0923",
        reset_eta: "\u23F1 \u0930\u0940\u0938\u0947\u091F \u092E\u0947\u0902 %h \u0918\u0902\u091F\u0947 %m \u092E\u093F\u0928\u091F",
        tg_connect: "\u{1F4E1} \u091F\u0947\u0932\u0940\u0917\u094D\u0930\u093E\u092E \u0915\u0928\u0947\u0915\u094D\u091F",
        tg_disconnect: "\u{1F4E1} \u091F\u0947\u0932\u0940\u0917\u094D\u0930\u093E\u092E \u0921\u093F\u0938\u094D\u0915\u0928\u0947\u0915\u094D\u091F",
        tg_detail: "\u{1F4EC} \u0935\u093F\u0938\u094D\u0924\u0943\u0924 \u0938\u0942\u091A\u0928\u093E\u090F\u0902 \u0932\u0947\u0902",
        save: "\u{1F4BE} \u0938\u0939\u0947\u091C\u0947\u0902",
        settings: "\u2699 \u0938\u0947\u091F\u093F\u0902\u0917\u094D\u0938",
        max_iter: "\u0905\u0927\u093F\u0915\u0924\u092E \u0932\u0942\u092A",
        iter_delay: "\u092A\u0941\u0928\u0930\u093E\u0935\u0943\u0924\u094D\u0924\u093F \u0926\u0947\u0930\u0940 (\u0938\u0947\u0915\u0902\u0921)",
        allow_prd_mod: "\u092A\u0940\u0906\u0930\u0921\u0940 \u0938\u0902\u0936\u094B\u0927\u0928 \u0915\u0940 \u0905\u0928\u0941\u092E\u0924\u093F \u0926\u0947\u0902",
        auto_start: "\u{1F680} \u0911\u091F\u094B-\u0938\u094D\u091F\u093E\u0930\u094D\u091F \u092A\u0940\u0906\u0930\u0921\u0940",
        auto_commit: "\u{1F33F} \u0917\u093F\u091F \u0911\u091F\u094B \u0915\u092E\u093F\u091F",
        auto_del_branch: "\u{1F5D1} \u0911\u091F\u094B \u092C\u094D\u0930\u093E\u0902\u091A \u0939\u091F\u093E\u090F\u0902",
        code_review: "\u{1F4DD} \u0915\u094B\u0921 \u0938\u092E\u0940\u0915\u094D\u0937\u093E",
        auto_push: "\u{1F680} \u0911\u091F\u094B \u092A\u0941\u0936",
        auto_install: "\u2B06 \u0905\u092A\u0921\u0947\u091F \u0938\u094D\u0935\u0924: \u0907\u0902\u0938\u094D\u091F\u0949\u0932 \u0915\u0930\u0947\u0902",
        check_updates: "\u{1F50D} \u0905\u092A\u0921\u0947\u091F \u091C\u093E\u0902\u091A\u0947\u0902",
        no_git_cred: "\u26A0 \u0917\u093F\u091F \u0915\u094D\u0930\u0947\u0921\u0947\u0902\u0936\u093F\u092F\u0932\u094D\u0938 \u0928\u0939\u0940\u0902 \u0939\u0948\u0902\u0964",
        write_prd_ws: "\u{1F4CB} write-prd (\u0915\u093E\u0930\u094D\u092F\u0938\u094D\u0925\u093E\u0928)",
        consecutive_errors: "%err (%cnt \u092C\u093E\u0930)",
        tasks_progress: "%completed / %total \u0915\u093E\u0930\u094D\u092F (%pct%)",
        update_to: "v%old -> v%new",
        update_btn: "\u2B06 \u0905\u092A\u0921\u0947\u091F v%version",
        media_attached: " \u{1F4CE}%cnt",
        iteration_log: "\u092A\u0941\u0928\u0930\u093E\u0935\u0943\u0924\u094D\u0924\u093F %iter",
        added_log: "+%add",
        removed_log: "-%rem",
        ralph_loop_section: "\u{1F504} Ralph Loop",
        code_review_section: "\u{1F4DD} \u0915\u094B\u0921 \u0938\u092E\u0940\u0915\u094D\u0937\u093E",
        code_review_model_label: "\u0938\u092E\u0940\u0915\u094D\u0937\u093E \u092E\u0949\u0921\u0932"
      },
      ar: {
        update_available: "\u062A\u062D\u062F\u064A\u062B \u0645\u062A\u0627\u062D \u{1F195}",
        update_now: "\u062A\u062D\u062F\u064A\u062B \u0627\u0644\u0622\u0646 \u2B06",
        error_occurred: "\u062D\u062F\u062B \u062E\u0637\u0623 \u274C",
        on_auto_accept: "\u0646\u0634\u0637 - \u0642\u0628\u0648\u0644 \u062A\u0644\u0642\u0627\u0626\u064A ON",
        off: "Auto Accept OFF",
        idle: "IDLE",
        running: "RUNNING",
        quota_paused: "QUOTA PAUSED",
        stopping: "STOPPING...",
        current_iteration: "\u0627\u0644\u062A\u0643\u0631\u0627\u0631 \u0627\u0644\u062D\u0627\u0644\u064A",
        start: "\u0628\u062F\u0621 \u25B6",
        stop: "\u0625\u064A\u0642\u0627\u0641 \u23F9",
        task_queue: "\u0642\u0627\u0626\u0645\u0629 \u0627\u0644\u0645\u0647\u0627\u0645 \u{1F4EC}",
        task_placeholder: "...\u0623\u062F\u062E\u0644 \u0627\u0644\u0645\u0647\u0645\u0629",
        enqueue_task: "\u0623\u0636\u0641 \u0644\u0644\u0642\u0627\u0626\u0645\u0629 \u{1F4E5}",
        start_task: "\u0628\u062F\u0621 \u0627\u0644\u0645\u0647\u0645\u0629 \u{1F680}",
        no_queued_tasks: "\u0644\u0627 \u062A\u0648\u062C\u062F \u0645\u0647\u0627\u0645 \u0641\u064A \u0627\u0644\u0642\u0627\u0626\u0645\u0629",
        task_file: "\u0645\u0644\u0641 \u0627\u0644\u0645\u0647\u0627\u0645 \u{1F4CB}",
        not_selected: "\u063A\u064A\u0631 \u0645\u062D\u062F\u062F",
        sample_prd: "PRD \u0625\u0646\u0634\u0627\u0621 \u0639\u064A\u0646\u0629 \u{1F4DD}",
        prd_changes: "PRD \u0627\u0644\u062A\u063A\u064A\u064A\u0631\u0627\u062A \u{1F4DD}",
        live_logs: "\u0627\u0644\u0633\u062C\u0644\u0627\u062A \u{1F4DC}",
        no_logs: "\u0644\u0627 \u0633\u062C\u0644\u0627\u062A",
        ai_quota: "\u062D\u0635\u0629 \u0627\u0644\u0630\u0643\u0627\u0621 \u{1F50B}",
        refresh: "\u{1F504}",
        connecting: "...\u064A\u062A\u0635\u0644",
        loading_data: "...\u062C\u0627\u0631\u064A \u0627\u0644\u062A\u062D\u0645\u064A\u0644",
        no_models: "\u0644\u0627 \u062A\u0648\u062C\u062F \u0646\u0645\u0627\u0630\u062C",
        reset_calc: "...\u0625\u0639\u0627\u062F\u0629 \u0627\u0644\u062A\u0639\u064A\u064A\u0646: \u062D\u0633\u0627\u0628 \u23F1",
        reset_done: "\u0625\u0639\u0627\u062F\u0629 \u0627\u0644\u062A\u0639\u064A\u064A\u0646 \u0627\u0643\u062A\u0645\u0644\u062A \u23F1",
        reset_eta: "\u062F\u0642\u064A\u0642\u0629 %m \u0633\u0627\u0639\u0629 %h \u0627\u0644\u062A\u0639\u064A\u064A\u0646 \u0641\u064A \u23F1",
        tg_connect: "\u0627\u062A\u0635\u0627\u0644 \u062A\u064A\u0644\u064A\u062C\u0631\u0627\u0645 \u{1F4E1}",
        tg_disconnect: "\u0642\u0637\u0639 \u062A\u064A\u0644\u064A\u062C\u0631\u0627\u0645 \u{1F4E1}",
        tg_detail: "\u0625\u0634\u0639\u0627\u0631\u0627\u062A \u0645\u0641\u0635\u0644\u0629 \u{1F4EC}",
        save: "\u062D\u0641\u0638 \u{1F4BE}",
        settings: "\u0627\u0644\u0625\u0639\u062F\u0627\u062F\u0627\u062A \u2699",
        max_iter: "\u0623\u0642\u0635\u0649 \u0627\u0644\u062A\u0643\u0631\u0627\u0631\u0627\u062A",
        iter_delay: "\u0627\u0644\u0627\u0646\u062A\u0638\u0627\u0631 (\u062B\u0627\u0646\u064A\u0629)",
        allow_prd_mod: "PRD \u062A\u0639\u062F\u064A\u0644",
        auto_start: "\u0628\u062F\u0621 \u062A\u0644\u0642\u0627\u0626\u064A \u{1F680}",
        auto_commit: "\u062D\u0641\u0638 \u062A\u0644\u0642\u0627\u0626\u064A \u062C\u064A\u062A \u{1F33F}",
        auto_del_branch: "\u0645\u0633\u062D \u0645\u0633\u0627\u0631 \u0627\u0644\u0639\u0645\u0644 \u{1F5D1}",
        code_review: "\u0645\u0631\u0627\u062C\u0639\u0629 \u0627\u0644\u0643\u0648\u062F \u{1F4DD}",
        auto_push: "\u062F\u0641\u0639 \u062A\u0644\u0642\u0627\u0626\u064A \u{1F680}",
        auto_install: "\u0627\u0644\u062A\u062B\u0628\u064A\u062A \u0627\u0644\u062A\u0644\u0642\u0627\u0626\u064A \u0644\u0644\u062A\u062D\u062F\u064A\u062B\u0627\u062A \u2B06",
        check_updates: "\u0627\u0644\u062A\u062D\u0642\u0642 \u0645\u0646 \u0627\u0644\u062A\u062D\u062F\u064A\u062B\u0627\u062A \u{1F50D}",
        no_git_cred: ".\u0623\u0630\u0648\u0646\u0627\u062A \u062C\u064A\u062A \u0645\u0641\u0642\u0648\u062F\u0629 \u26A0",
        write_prd_ws: "(\u0627\u0644\u0645\u0633\u0627\u0631) write-prd \u{1F4CB}",
        consecutive_errors: "(\u0645\u062A\u062A\u0627\u0644\u064A %cnt) %err",
        tasks_progress: "(%pct%) %total / %completed",
        update_to: "v%new <- v%old",
        update_btn: "v%version \u062A\u062D\u062F\u064A\u062B \u2B06",
        media_attached: " \u{1F4CE}%cnt",
        iteration_log: "\u0627\u0644\u062A\u0643\u0631\u0627\u0631 %iter",
        added_log: "+%add",
        removed_log: "-%rem",
        ralph_loop_section: "\u{1F504} Ralph Loop",
        code_review_section: "\u{1F4DD} \u0645\u0631\u0627\u062C\u0639\u0629 \u0627\u0644\u0643\u0648\u062F",
        code_review_model_label: "\u0646\u0645\u0648\u0630\u062C \u0627\u0644\u0645\u0631\u0627\u062C\u0639\u0629"
      }
    };
    function getSidebarHtml(webview, langId = "en") {
      let lang = "en";
      if (translations[langId]) {
        lang = langId;
      } else {
        const baseLang = langId.split("-")[0];
        if (translations[baseLang])
          lang = baseLang;
        else if (translations[langId.toLowerCase()])
          lang = langId.toLowerCase();
      }
      const tData = translations[lang] || translations.en;
      function t(key, args) {
        let str = tData[key] || translations.en[key] || key;
        if (args) {
          for (const [k, v] of Object.entries(args)) {
            str = str.replace("%" + k, v);
          }
        }
        return str;
      }
      const nonce = crypto.randomBytes(16).toString("hex");
      return (
        /*html*/
        `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
    :root {
        --bg: var(--vscode-sideBar-background);
        --fg: var(--vscode-sideBar-foreground, var(--vscode-foreground));
        --btn-bg: var(--vscode-button-background);
        --btn-fg: var(--vscode-button-foreground);
        --btn-hover: var(--vscode-button-hoverBackground);
        --btn-secondary-bg: var(--vscode-button-secondaryBackground);
        --btn-secondary-fg: var(--vscode-button-secondaryForeground);
        --input-bg: var(--vscode-input-background);
        --input-fg: var(--vscode-input-foreground);
        --input-border: var(--vscode-input-border, transparent);
        --border: var(--vscode-panel-border, rgba(128,128,128,0.2));
        --danger: var(--vscode-errorForeground, #f44);
        --warning: var(--vscode-editorWarning-foreground, #fa3);
        --success: #4caf50;
        --accent: var(--vscode-focusBorder, #007acc);
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }

    body {
        font-family: var(--vscode-font-family);
        font-size: var(--vscode-font-size, 13px);
        color: var(--fg);
        background: var(--bg);
        padding: 12px;
        line-height: 1.4;
    }

    .section {
        margin-bottom: 16px;
        padding-bottom: 14px;
        border-bottom: 1px solid var(--border);
    }
    .section:last-child { border-bottom: none; }

    .section-title {
        font-size: 11px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.8px;
        margin-bottom: 10px;
        opacity: 0.7;
    }

    /* \u2500\u2500\u2500 Buttons \u2500\u2500\u2500 */
    .btn {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        width: 100%;
        padding: 7px 12px;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-family: inherit;
        font-size: 12px;
        font-weight: 500;
        transition: background 0.15s, opacity 0.15s;
    }
    .btn:hover { opacity: 0.9; }
    .btn:active { opacity: 0.7; }

    .btn-primary {
        background: var(--btn-bg);
        color: var(--btn-fg);
    }
    .btn-primary:hover { background: var(--btn-hover); }

    .btn-secondary {
        background: var(--btn-secondary-bg);
        color: var(--btn-secondary-fg);
    }

    .btn-danger {
        background: var(--danger);
        color: #fff;
    }

    .btn-success {
        background: var(--success);
        color: #fff;
    }

    .btn-toggle {
        position: relative;
        overflow: hidden;
    }
    .btn-toggle.active {
        background: var(--warning);
        color: #000;
    }

    .btn + .btn { margin-top: 6px; }

    /* \u2500\u2500\u2500 Indicator Pill \u2500\u2500\u2500 */
    .status-pill {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 3px 10px;
        border-radius: 12px;
        font-size: 11px;
        font-weight: 600;
    }
    .status-pill .dot {
        width: 7px; height: 7px;
        border-radius: 50%;
    }
    .status-pill.idle   .dot { background: #888; }
    .status-pill.running .dot { background: var(--success); animation: pulse 1.2s infinite; }
    .status-pill.stopping .dot { background: var(--danger); animation: pulse 0.6s infinite; }
    .status-pill.quota_paused .dot { background: var(--warning); animation: pulse 1.8s infinite; }

    @keyframes pulse {
        0%, 100% { opacity: 1; }
        50% { opacity: 0.3; }
    }

    /* \u2500\u2500\u2500 Progress \u2500\u2500\u2500 */
    .progress-bar-container {
        width: 100%;
        height: 6px;
        background: rgba(128,128,128,0.2);
        border-radius: 3px;
        overflow: hidden;
        margin: 8px 0;
    }
    .progress-bar-fill {
        height: 100%;
        background: var(--accent);
        border-radius: 3px;
        transition: width 0.4s ease;
    }

    .progress-text {
        font-size: 11px;
        opacity: 0.7;
    }

    /* \u2500\u2500\u2500 Inputs \u2500\u2500\u2500 */
    .form-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 8px;
    }
    .form-row label {
        font-size: 12px;
        flex-shrink: 0;
    }
    .form-row input[type="number"] {
        width: 70px;
        padding: 3px 6px;
        background: var(--input-bg);
        color: var(--input-fg);
        border: 1px solid var(--input-border);
        border-radius: 3px;
        font-family: inherit;
        font-size: 12px;
        text-align: right;
    }

    /* \u2500\u2500\u2500 Task File \u2500\u2500\u2500 */
    .task-file-name {
        font-size: 11px;
        padding: 4px 8px;
        background: var(--input-bg);
        border-radius: 3px;
        word-break: break-all;
        margin-bottom: 8px;
        opacity: 0.85;
        transition: background 0.15s, opacity 0.15s;
    }
    .task-file-name.clickable {
        cursor: pointer;
        text-decoration: underline;
        text-decoration-style: dotted;
        text-underline-offset: 2px;
    }
    .task-file-name.clickable:hover {
        opacity: 1;
        background: rgba(128,128,128,0.25);
    }

    /* \u2500\u2500\u2500 Checkbox Toggle \u2500\u2500\u2500 */
    .toggle-row {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-bottom: 6px;
        cursor: pointer;
        font-size: 12px;
    }
    .toggle-row input[type="checkbox"] {
        accent-color: var(--accent);
    }

    /* \u2500\u2500\u2500 Iteration Counter \u2500\u2500\u2500 */
    .iteration-display {
        font-size: 22px;
        font-weight: 700;
        text-align: center;
        margin: 6px 0;
    }
    .iteration-label { font-size: 11px; text-align: center; opacity: 0.6; }

    /* \u2500\u2500\u2500 Spinner \u2500\u2500\u2500 */
    @keyframes spin {
        to { transform: rotate(360deg); }
    }
    .spinner {
        display: inline-block;
        width: 14px; height: 14px;
        border: 2px solid rgba(255,255,255,0.3);
        border-top-color: #fff;
        border-radius: 50%;
        animation: spin 0.8s linear infinite;
    }

    /* \u2500\u2500\u2500 Error Banner \u2500\u2500\u2500 */
    .error-banner {
        display: none;
        background: rgba(244, 67, 54, 0.15);
        border: 1px solid var(--danger);
        border-radius: 4px;
        padding: 8px 10px;
        margin-bottom: 10px;
        font-size: 11px;
    }
    .error-banner.visible { display: block; }
    .error-banner .error-title {
        font-weight: 600;
        color: var(--danger);
        margin-bottom: 4px;
    }
    .error-banner .error-msg {
        opacity: 0.85;
        word-break: break-word;
    }

    /* \u2500\u2500\u2500 Log Panel \u2500\u2500\u2500 */
    .log-panel {
        max-height: 200px;
        overflow-y: auto;
        background: var(--input-bg);
        border-radius: 4px;
        padding: 6px 8px;
        font-size: 10px;
        font-family: var(--vscode-editor-font-family, monospace);
        line-height: 1.5;
    }
    .log-panel::-webkit-scrollbar {
        width: 5px;
    }
    .log-panel::-webkit-scrollbar-thumb {
        background: rgba(128,128,128,0.4);
        border-radius: 3px;
    }
    .log-line {
        white-space: pre-wrap;
        word-break: break-word;
        padding: 1px 0;
    }
    .log-line .log-time {
        opacity: 0.5;
        margin-right: 4px;
    }
    .log-line.log-error { color: var(--danger); }
    .log-line.log-warn { color: var(--warning); }
    .log-line.log-info { opacity: 0.85; }

    .log-empty {
        opacity: 0.4;
        text-align: center;
        padding: 10px;
        font-size: 11px;
    }

    /* \u2500\u2500\u2500 Quota Section \u2500\u2500\u2500 */
    .quota-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
    }
    .quota-refresh-btn {
        background: none;
        border: none;
        color: var(--fg);
        cursor: pointer;
        font-size: 13px;
        opacity: 0.5;
        transition: opacity 0.15s;
        padding: 2px 4px;
    }
    .quota-refresh-btn:hover { opacity: 1; }
    .quota-status {
        font-size: 10px;
        opacity: 0.5;
        margin-bottom: 8px;
    }
    .quota-model {
        margin-bottom: 6px;
    }
    .quota-model-row1 {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 11px;
        margin-bottom: 3px;
    }
    .quota-model-name {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        flex: 1;
    }
    .quota-pct {
        font-weight: 600;
        font-size: 11px;
        flex-shrink: 0;
    }
    .quota-model-row2 {
        display: flex;
        align-items: center;
        gap: 6px;
    }
    .quota-bar {
        flex: 1;
        height: 5px;
        background: rgba(128,128,128,0.2);
        border-radius: 3px;
        overflow: hidden;
    }
    .quota-bar-fill {
        height: 100%;
        border-radius: 3px;
        transition: width 0.5s ease, background 0.3s;
    }
    .quota-bar-fill.level-ok     { background: #4caf50; }
    .quota-bar-fill.level-caution { background: #ff9800; }
    .quota-bar-fill.level-warn   { background: #f57c00; }
    .quota-bar-fill.level-critical { background: #f44336; }
    .quota-bar-fill.level-empty  { background: #9e9e9e; }
    .quota-reset {
        font-size: 10px;
        opacity: 0.5;
        margin-top: 2px;
    }
    .quota-empty {
        opacity: 0.4;
        text-align: center;
        padding: 10px;
        font-size: 11px;
    }
    .quota-list {
        max-height: 240px;
        overflow-y: auto;
    }
    .quota-list::-webkit-scrollbar { width: 4px; }
    .quota-list::-webkit-scrollbar-thumb { background: rgba(128,128,128,0.3); border-radius: 2px; }

    /* \u2500\u2500\u2500 Version Footer \u2500\u2500\u2500 */
    .version-footer {
        margin-top: 12px;
        padding-top: 10px;
        border-top: 1px solid var(--border);
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        font-size: 10px;
        opacity: 0.45;
        transition: opacity 0.2s;
    }
    .version-footer:hover { opacity: 0.75; }
    .version-footer .version-icon {
        font-size: 12px;
    }

    /* \u2500\u2500\u2500 Update Banner \u2500\u2500\u2500 */
    .update-banner {
        display: none;
        background: linear-gradient(135deg, rgba(76, 175, 80, 0.15), rgba(33, 150, 243, 0.15));
        border: 1px solid var(--success);
        border-radius: 6px;
        padding: 10px 12px;
        margin-bottom: 12px;
        animation: updatePulse 2s ease-in-out infinite;
    }
    .update-banner.visible { display: block; }
    @keyframes updatePulse {
        0%, 100% { border-color: var(--success); }
        50% { border-color: var(--accent); }
    }
    .update-banner-title {
        font-size: 12px;
        font-weight: 600;
        color: var(--success);
        margin-bottom: 6px;
    }
    .update-banner-version {
        font-size: 11px;
        margin-bottom: 8px;
        opacity: 0.85;
    }
    .update-banner .btn {
        font-size: 11px;
        padding: 5px 10px;
    }

    /* \u2500\u2500\u2500 Version Buttons \u2500\u2500\u2500 */
    .version-buttons {
        margin-top: 8px;
    }
    .version-buttons:empty {
        display: none;
    }
    .version-btn {
        display: flex;
        align-items: center;
        gap: 6px;
        width: 100%;
        padding: 5px 10px;
        border: 1px solid rgba(76, 175, 80, 0.3);
        border-radius: 4px;
        cursor: pointer;
        font-family: inherit;
        font-size: 11px;
        font-weight: 500;
        background: rgba(76, 175, 80, 0.08);
        color: var(--fg);
        transition: background 0.15s, border-color 0.15s;
    }
    .version-btn:hover {
        background: rgba(76, 175, 80, 0.2);
        border-color: var(--success);
    }
    .version-btn:active {
        opacity: 0.7;
    }
    .version-btn + .version-btn {
        margin-top: 4px;
    }

    /* \u2500\u2500\u2500 Telegram Section \u2500\u2500\u2500 */
    .telegram-section .telegram-status {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 8px;
        font-size: 12px;
    }
    .telegram-section .telegram-status-text {
        opacity: 0.85;
    }
    .telegram-form {
        margin-top: 10px;
        padding: 10px;
        background: var(--input-bg);
        border-radius: 6px;
        border: 1px solid var(--border);
    }
    .telegram-form label {
        display: block;
        font-size: 11px;
        margin-bottom: 3px;
        opacity: 0.7;
    }
    .telegram-input {
        width: 100%;
        padding: 5px 8px;
        margin-bottom: 8px;
        background: var(--bg);
        color: var(--input-fg);
        border: 1px solid var(--input-border);
        border-radius: 4px;
        font-family: inherit;
        font-size: 12px;
    }
    .telegram-input:focus {
        outline: 1px solid var(--accent);
    }

    /* \u2500\u2500\u2500 Task Queue Section \u2500\u2500\u2500 */
    .task-queue-textarea {
        width: 100%;
        padding: 6px 8px;
        margin-bottom: 8px;
        background: var(--input-bg);
        color: var(--input-fg);
        border: 1px solid var(--input-border);
        border-radius: 4px;
        font-family: inherit;
        font-size: 12px;
        resize: vertical;
        line-height: 1.4;
    }
    .task-queue-textarea:focus {
        outline: 1px solid var(--accent);
    }
    .task-queue-list {
        margin-top: 10px;
    }
    .task-queue-item {
        display: flex;
        align-items: flex-start;
        gap: 6px;
        padding: 6px 8px;
        margin-bottom: 4px;
        background: var(--input-bg);
        border-radius: 4px;
        font-size: 11px;
        line-height: 1.4;
    }
    .task-queue-item-text {
        flex: 1;
        word-break: break-word;
        white-space: pre-wrap;
    }
    .task-queue-item-index {
        flex-shrink: 0;
        font-weight: 600;
        opacity: 0.5;
        min-width: 18px;
    }
    .task-queue-delete-btn {
        flex-shrink: 0;
        background: none;
        border: none;
        color: var(--danger);
        cursor: pointer;
        font-size: 12px;
        padding: 0 2px;
        opacity: 0.6;
        transition: opacity 0.15s;
    }
    .task-queue-delete-btn:hover {
        opacity: 1;
    }
    .task-queue-empty {
        opacity: 0.4;
        text-align: center;
        padding: 8px;
        font-size: 11px;
    }

    /* \u2500\u2500\u2500 Collapsible Section \u2500\u2500\u2500 */
    .collapsible-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        cursor: pointer;
        padding: 8px 4px;
        margin-bottom: 4px;
        border-radius: 4px;
        transition: background 0.15s;
        user-select: none;
    }
    .collapsible-header:hover {
        background: rgba(128,128,128,0.1);
    }
    .collapsible-header .section-title {
        margin-bottom: 0;
    }
    .collapsible-chevron {
        font-size: 10px;
        opacity: 0.5;
        transition: transform 0.25s ease;
    }
    .collapsible-header.open .collapsible-chevron {
        transform: rotate(90deg);
    }
    .collapsible-body {
        max-height: 0;
        overflow: hidden;
        transition: max-height 0.3s ease;
    }
    .collapsible-body.open {
        max-height: 3000px;
    }
</style>
</head>
<body>
        <div id="updateVersionText" class="update-banner-version"></div>
    </div>

    <!-- \u2550\u2550\u2550 Error Banner \u2550\u2550\u2550 -->
    <div id="errorBanner" class="error-banner">
        <div class="error-title">${t("error_occurred")}</div>
        <div id="errorMsg" class="error-msg"></div>
    </div>

    <!-- \u2550\u2550\u2550 Auto Accept Section \u2550\u2550\u2550 -->
    <div class="section">
        <button id="btnToggleAutoAccept" class="btn btn-toggle">
            <span id="autoAcceptIcon">\u{1F6AB}</span>
            <span id="autoAcceptLabel">${t("off")}</span>
        </button>
    </div>

    <!-- \u2550\u2550\u2550 Telegram Section \u2550\u2550\u2550 -->
    <div class="section telegram-section">
        <button id="btnToggleTelegram" class="btn btn-toggle">
            ${t("tg_connect")}
        </button>
        <div id="telegramCredForm" class="telegram-form" style="display:none;">
            <label for="inputTelegramToken">Bot Token</label>
            <input id="inputTelegramToken" class="telegram-input" type="text" placeholder="123456:ABC-DEF..." />
            <label for="inputTelegramChatId">Chat ID</label>
            <input id="inputTelegramChatId" class="telegram-input" type="text" placeholder="-100xxxxxxxxxx" />
            <button id="btnSaveTelegramCred" class="btn btn-primary">${t("save")}</button>
        </div>
        <label id="labelTelegramDetail" class="toggle-row" style="display:none;">
            <input id="chkTelegramDetail" type="checkbox" />
            ${t("tg_detail")}
        </label>
    </div>

    <!-- \u2550\u2550\u2550 Ralph Loop Collapsible Section \u2550\u2550\u2550 -->
    <div class="section" style="padding-bottom:0;">
        <div id="ralphCollapsibleHeader" class="collapsible-header">
            <div class="section-title">${t("ralph_loop_section")}</div>
            <span class="collapsible-chevron">\u25B6</span>
        </div>
        <div id="ralphCollapsibleBody" class="collapsible-body">

        <!-- Write PRD Installer -->
        <button id="btnSetWritePrdWorkspace" class="btn btn-primary" style="margin-bottom:14px;">${t("write_prd_ws")}</button>

        <!-- Ralph Loop Status & Controls -->
        <div style="padding-bottom:14px; border-bottom:1px solid var(--border); margin-bottom:16px;">
            <!-- Status -->
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                <span id="ralphStatus" class="status-pill idle">
                    <span class="dot"></span>
                    <span id="ralphStatusText">IDLE</span>
                </span>
            </div>

            <!-- Iteration Counter -->
            <div id="iterationArea" style="display:none;">
                <div class="iteration-label">${t("current_iteration")}</div>
                <div id="iterationCount" class="iteration-display">0</div>
            </div>

            <!-- Progress -->
            <div id="progressArea" style="display:none;">
                <div class="progress-bar-container">
                    <div id="progressFill" class="progress-bar-fill" style="width:0%"></div>
                </div>
                <div id="progressText" class="progress-text">0 / 0 tasks</div>
            </div>

        </div>

        <!-- Task Queue -->
        <div style="padding-bottom:14px; border-bottom:1px solid var(--border); margin-bottom:16px;">
            <div class="section-title">${t("task_queue")}</div>
            <textarea id="inputTaskQueue" class="task-queue-textarea" rows="3" placeholder="${t("task_placeholder")}"></textarea>
            <button id="btnEnqueueTask" class="btn btn-primary">${t("enqueue_task")}</button>
            <div id="taskQueueList" class="task-queue-list"></div>
        </div>

        <!-- Task File -->
        <div style="padding-bottom:14px; border-bottom:1px solid var(--border); margin-bottom:16px;">
            <div class="section-title">${t("task_file")}</div>
            <div style="display:flex; align-items:center; gap:4px; margin-bottom:6px;">
                <div id="taskFileName" class="task-file-name" style="flex:1; margin-bottom:0;">${t("not_selected")}</div>
                <button id="btnSelectTaskFile" class="btn btn-secondary" style="width:auto; flex-shrink:0; padding:4px 8px;">\u{1F4C2}</button>
            </div>
            <button id="btnGenerateSamplePrd" class="btn btn-secondary" style="margin-bottom:8px;">
                ${t("sample_prd")}
            </button>

            <!-- Moved Controls -->
            <label id="labelAutoStart" class="toggle-row" style="margin-bottom:8px;">
                <input id="chkAutoStart" type="checkbox" />
                ${t("auto_start")}
            </label>

            <button id="btnStartRalph" class="btn btn-success">
                ${t("start")}
            </button>
            <button id="btnStopRalph" class="btn btn-secondary" style="display:none;">
                ${t("stop")}
            </button>
        </div>

        <!-- PRD Changes -->
        <div id="prdChangesSection" style="display:none; padding-bottom:14px; border-bottom:1px solid var(--border); margin-bottom:16px;">
            <div class="section-title">${t("prd_changes")}</div>
            <div id="prdChangesPanel" class="log-panel" style="max-height:140px;"></div>
        </div>


        <!-- Settings -->
        <div style="padding-bottom:8px;">
            <div class="section-title">${t("settings")}</div>
            <div class="form-row">
                <label>${t("max_iter")}</label>
                <input id="inputMaxIter" type="number" min="1" max="999" value="50" />
            </div>
            <div class="form-row">
                <label>${t("iter_delay")}</label>
                <input id="inputDelay" type="number" min="0.5" max="120" step="0.5" value="1.5" />
            </div>

            <label id="labelAllowPrdMod" class="toggle-row">
                <input id="chkAllowPrdMod" type="checkbox" />
                ${t("allow_prd_mod")}
            </label>


            <label id="labelAutoCommit" class="toggle-row">
                <input id="chkAutoCommit" type="checkbox" />
                ${t("auto_commit")}
            </label>
            <label id="labelAutoDeleteBranch" class="toggle-row">
                <input id="chkAutoDeleteBranch" type="checkbox" />
                ${t("auto_del_branch")}
            </label>

            <label id="labelAutoPush" class="toggle-row">
                <input id="chkAutoPush" type="checkbox" />
                ${t("auto_push")}
            </label>

        </div>

        </div><!-- end collapsible-body -->
    </div><!-- end Ralph Loop collapsible section -->

    <!-- \u2550\u2550\u2550 Code Review Collapsible Section \u2550\u2550\u2550 -->
    <div class="section" style="padding-bottom:0;">
        <div id="codeReviewCollapsibleHeader" class="collapsible-header">
            <div class="section-title">${t("code_review_section")}</div>
            <span class="collapsible-chevron">\u25B6</span>
        </div>
        <div id="codeReviewCollapsibleBody" class="collapsible-body">
            <div style="padding-bottom:8px;">
                <label id="labelEnableCodeReview" class="toggle-row">
                    <input id="chkEnableCodeReview" type="checkbox" />
                    ${t("code_review")}
                </label>

                <div class="form-row" id="codeReviewModelRow">
                    <label>${t("code_review_model_label")}</label>
                    <select id="selectCodeReviewModel" style="width:100%;padding:4px 8px;background:var(--input-bg);color:var(--input-fg);border:1px solid var(--input-border);border-radius:4px;font-family:inherit;font-size:12px;">
                        <option value="flash">Gemini Flash</option>
                        <option value="gemini pro">Gemini Pro</option>
                        <option value="gemini pro high">Gemini Pro (High)</option>
                        <option value="opus">Claude Opus</option>
                        <option value="sonnet">Claude Sonnet</option>
                        <option value="gpt">GPT</option>
                    </select>
                </div>
            </div>
        </div><!-- end code review collapsible-body -->
    </div><!-- end Code Review collapsible section -->

    <!-- \u2550\u2550\u2550 AI Quota Section \u2550\u2550\u2550 -->
    <div class="section" id="quotaSection">
        <div class="quota-header">
            <div class="section-title">${t("ai_quota")}</div>
            <button id="btnRefreshQuota" class="quota-refresh-btn" title="\uC0C8\uB85C\uACE0\uCE68">\u{1F504}</button>
        </div>
        <div id="quotaStatus" class="quota-status">${t("connecting")}</div>
        <div id="quotaList" class="quota-list">
            <div class="quota-empty">${t("loading_data")}</div>
        </div>
    </div>

    <!-- \u2550\u2550\u2550 Live Logs Section \u2550\u2550\u2550 -->
    <div class="section">
        <div class="section-title">${t("live_logs")}</div>
        <div id="logPanel" class="log-panel">
            <div class="log-empty">${t("no_logs")}</div>
        </div>
    </div>

    <!-- \u2550\u2550\u2550 Version Footer \u2550\u2550\u2550 -->
    <div class="version-footer">
        <span class="version-icon">\u{1F680}</span>
        <span>AutoAntigravity</span>
        <span id="versionText">v--</span>
    </div>

<script nonce="${nonce}">

    const __LOCALES__ = ${JSON.stringify(tData)};
    function t(key, args) {
        let str = __LOCALES__[key] || key;
        if(args) {
            for(const [k, v] of Object.entries(args)) {
                str = str.replace('%'+k, v);
            }
        }
        return str;
    }
    const vscodeApi = acquireVsCodeApi();
    let currentTaskFilePath = null;

    // \u2500\u2500\u2500 Collapsible Ralph Loop Section \u2500\u2500\u2500\u2500\u2500
    const _ralphHeader = document.getElementById('ralphCollapsibleHeader');
    const _ralphBody = document.getElementById('ralphCollapsibleBody');
    _ralphHeader.addEventListener('click', () => {
        _ralphHeader.classList.toggle('open');
        _ralphBody.classList.toggle('open');
    });
    function _ensureRalphOpen() {
        if (!_ralphBody.classList.contains('open')) {
            _ralphHeader.classList.add('open');
            _ralphBody.classList.add('open');
        }
    }

    // \u2500\u2500\u2500 Collapsible Code Review Section \u2500\u2500\u2500\u2500\u2500
    const _crHeader = document.getElementById('codeReviewCollapsibleHeader');
    const _crBody = document.getElementById('codeReviewCollapsibleBody');
    _crHeader.addEventListener('click', () => {
        _crHeader.classList.toggle('open');
        _crBody.classList.toggle('open');
    });

    // \u2500\u2500\u2500 Event Bindings (CSP-safe, no inline onclick) \u2500\u2500\u2500\u2500\u2500
    document.getElementById('btnToggleAutoAccept').addEventListener('click', () => {
        vscodeApi.postMessage({ command: 'toggleAutoAccept' });
    });
    document.getElementById('btnStartRalph').addEventListener('click', () => {
        vscodeApi.postMessage({ command: 'startRalph' });
    });
    document.getElementById('btnStopRalph').addEventListener('click', () => {
        vscodeApi.postMessage({ command: 'stopRalph' });
    });
    document.getElementById('btnSelectTaskFile').addEventListener('click', () => {
        vscodeApi.postMessage({ command: 'selectTaskFile' });
    });
    document.getElementById('btnGenerateSamplePrd').addEventListener('click', () => {
        vscodeApi.postMessage({ command: 'generateSamplePrd' });
    });
    document.getElementById('btnRefreshQuota').addEventListener('click', () => {
        vscodeApi.postMessage({ command: 'refreshQuota' });
    });
    document.getElementById('taskFileName').addEventListener('click', () => {
        if (currentTaskFilePath) {
            vscodeApi.postMessage({ command: 'openTaskFile', filePath: currentTaskFilePath });
        }
    });
    document.getElementById('inputMaxIter').addEventListener('change', (e) => {
        vscodeApi.postMessage({ command: 'setMaxIterations', value: parseInt(e.target.value, 10) || 50 });
    });
    document.getElementById('inputDelay').addEventListener('change', (e) => {
        vscodeApi.postMessage({ command: 'setIterationDelay', value: (parseInt(e.target.value, 10) || 3) * 1000 });
    });

    document.getElementById('labelAllowPrdMod').addEventListener('click', (e) => {
        e.preventDefault();
        vscodeApi.postMessage({ command: 'toggleAllowPrdMod' });
    });
    document.getElementById('labelAutoStart').addEventListener('click', (e) => {
        e.preventDefault();
        vscodeApi.postMessage({ command: 'toggleAutoStart' });
    });
    document.getElementById('labelAutoCommit').addEventListener('click', (e) => {
        e.preventDefault();
        vscodeApi.postMessage({ command: 'toggleAutoCommit' });
    });
    document.getElementById('labelAutoDeleteBranch').addEventListener('click', (e) => {
        e.preventDefault();
        vscodeApi.postMessage({ command: 'toggleAutoDeleteBranch' });
    });
    document.getElementById('labelAutoPush').addEventListener('click', (e) => {
        e.preventDefault();
        vscodeApi.postMessage({ command: 'toggleAutoPush' });
    });
    document.getElementById('labelEnableCodeReview').addEventListener('click', (e) => {
        e.preventDefault();
        vscodeApi.postMessage({ command: 'toggleEnableCodeReview' });
    });
    document.getElementById('selectCodeReviewModel').addEventListener('change', (e) => {
        vscodeApi.postMessage({ command: 'setCodeReviewModel', value: e.target.value });
    });

    document.getElementById('btnToggleTelegram').addEventListener('click', () => {
        vscodeApi.postMessage({ command: 'toggleTelegram' });
    });
    document.getElementById('labelTelegramDetail').addEventListener('click', (e) => {
        e.preventDefault();
        vscodeApi.postMessage({ command: 'toggleTelegramDetail' });
    });
    document.getElementById('btnSaveTelegramCred').addEventListener('click', () => {
        const botToken = document.getElementById('inputTelegramToken').value.trim();
        const chatId = document.getElementById('inputTelegramChatId').value.trim();
        vscodeApi.postMessage({ command: 'saveTelegramCred', botToken, chatId });
    });
    document.getElementById('btnSetWritePrdWorkspace').addEventListener('click', () => {
        vscodeApi.postMessage({ command: 'setWritePrdWorkspace' });
    });

    document.getElementById('btnEnqueueTask').addEventListener('click', () => {
        const text = document.getElementById('inputTaskQueue').value.trim();
        if (text) {
            vscodeApi.postMessage({ command: 'enqueueTask', text });
            document.getElementById('inputTaskQueue').value = '';
        }
    });
    document.getElementById('taskQueueList').addEventListener('click', (e) => {
        const btn = e.target.closest('.task-queue-delete-btn');
        if (btn && btn.dataset.index !== undefined) {
            vscodeApi.postMessage({ command: 'dequeueTask', index: parseInt(btn.dataset.index, 10) });
        }
    });

    // \u2500\u2500\u2500 State Handling \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
    window.addEventListener('message', (event) => {
        const { command, state } = event.data;
        if (command === 'updateState') {
            applyState(state);
        }
    });

    function applyState(s) {
        // Auto Accept
        const btn = document.getElementById('btnToggleAutoAccept');
        const label = document.getElementById('autoAcceptLabel');
        if (s.autoAcceptEnabled) {
            btn.classList.add('active');
            label.textContent = t('on_auto_accept');
        } else {
            btn.classList.remove('active');
            label.textContent = t('off');
        }

        // Error Banner
        const errorBanner = document.getElementById('errorBanner');
        const errorMsg = document.getElementById('errorMsg');
        if (s.lastError) {
            errorBanner.classList.add('visible');
            errorMsg.textContent = t('consecutive_errors', { err: s.lastError, cnt: s.consecutiveErrors });
        } else {
            errorBanner.classList.remove('visible');
        }

        // Ralph Status
        const pill = document.getElementById('ralphStatus');
        const statusText = document.getElementById('ralphStatusText');
        pill.className = 'status-pill ' + s.ralphState;

        const iterArea = document.getElementById('iterationArea');
        const progressArea = document.getElementById('progressArea');
        const btnStart = document.getElementById('btnStartRalph');
        const btnStop = document.getElementById('btnStopRalph');

         switch (s.ralphState) {
            case 'running':
                _ensureRalphOpen();
                pill.style.display = '';
                statusText.textContent = t('running');
                iterArea.style.display = 'block';
                progressArea.style.display = 'block';
                btnStart.style.display = 'none';
                btnStop.style.display = '';
                break;
            case 'quota_paused':
                pill.style.display = '';
                statusText.textContent = t('quota_paused');
                iterArea.style.display = 'block';
                progressArea.style.display = 'block';
                btnStart.style.display = 'none';
                btnStop.style.display = '';
                break;
            case 'stopping':
                pill.style.display = '';
                statusText.textContent = t('stopping');
                progressArea.style.display = 'none';
                btnStart.style.display = 'none';
                btnStop.style.display = 'none';
                break;
            default:
                pill.style.display = 'none';
                statusText.textContent = t('idle');
                iterArea.style.display = 'none';
                progressArea.style.display = 'none';
                btnStart.style.display = (s.taskFile && s.taskFileExists && !s.autoStart) ? '' : 'none';
                btnStop.style.display = 'none';
        }

        // Iteration
        document.getElementById('iterationCount').textContent = s.currentIteration || 0;

        // Progress
        if (s.progress && s.progress.total > 0) {
            const pct = Math.round((s.progress.completed / s.progress.total) * 100);
            document.getElementById('progressFill').style.width = pct + '%';
            document.getElementById('progressText').textContent =
                t('tasks_progress', { completed: s.progress.completed, total: s.progress.total, pct: pct });
        }

        // Task file
        const taskFileEl = document.getElementById('taskFileName');
        if (s.taskFile) {
            currentTaskFilePath = s.taskFile;
            const parts = s.taskFile.replace(/\\\\/g, '/').split('/');
            taskFileEl.textContent = parts[parts.length - 1];
            taskFileEl.classList.add('clickable');
            taskFileEl.title = s.taskFile;
        } else {
            currentTaskFilePath = null;
            taskFileEl.textContent = t('not_selected');
            taskFileEl.classList.remove('clickable');
            taskFileEl.title = '';
        }

        // Generate Sample PRD button visibility
        const btnPrd = document.getElementById('btnGenerateSamplePrd');
        btnPrd.style.display = (s.taskFile && s.taskFileExists) ? 'none' : '';

        // Settings
        document.getElementById('inputMaxIter').value = s.maxIterations;
        document.getElementById('inputDelay').value = s.iterationDelay / 1000;

        document.getElementById('chkAllowPrdMod').checked = s.allowPrdModification || false;
        document.getElementById('chkAutoStart').checked = s.autoStart || false;
        document.getElementById('chkAutoCommit').checked = !!s.autoCommit;
        document.getElementById('chkAutoDeleteBranch').checked = !!s.autoDeleteBranch;
        document.getElementById('chkAutoPush').checked = !!s.autoPush;
        document.getElementById('chkEnableCodeReview').checked = !!s.enableCodeReview;
        document.getElementById('selectCodeReviewModel').value = s.codeReviewModel || 'flash';
        // Show/hide model row based on code review enabled
        document.getElementById('codeReviewModelRow').style.display = s.enableCodeReview ? '' : 'none';

        // Version
        if (s.version) {
            document.getElementById('versionText').textContent = 'v' + s.version;
        }

        // \u2500\u2500\u2500 Telegram \u2500\u2500\u2500
        const tgBtn = document.getElementById('btnToggleTelegram');
        const tgCredForm = document.getElementById('telegramCredForm');

        if (s.telegramConnected) {
            tgBtn.classList.add('active');
            tgBtn.innerHTML = t('tg_disconnect');
            tgCredForm.style.display = 'none';
            document.getElementById('labelTelegramDetail').style.display = '';
            document.getElementById('chkTelegramDetail').checked = !!s.telegramDetailedNotification;
        } else {
            tgBtn.classList.remove('active');
            tgBtn.innerHTML = t('tg_connect');
            tgCredForm.style.display = s.showTelegramCredForm ? '' : 'none';
            document.getElementById('labelTelegramDetail').style.display = 'none';
        }

        // write-prd \uBC84\uD2BC \uD45C\uC2DC/\uC228\uAE40
        document.getElementById('btnSetWritePrdWorkspace').style.display = s.hasWritePrdWorkspace ? 'none' : '';

        // \u2500\u2500\u2500 Task Queue \u2500\u2500\u2500
        const queueList = document.getElementById('taskQueueList');
        const queueArr = s.taskQueue || [];
        if (queueArr.length === 0) {
            queueList.innerHTML = '<div style="opacity:0.4;text-align:center;padding:8px;font-size:11px;">'+t('no_queued_tasks')+'</div>';
        } else {
            let qhtml = '';
            for (let i = 0; i < queueArr.length; i++) {
                    const item = queueArr[i];
                    const itemText = typeof item === 'string' ? item : (item.text || '');
                    const mediaCount = (item.mediaPaths && item.mediaPaths.length) || 0;
                    const mediaTag = mediaCount > 0 ? t('media_attached', {cnt: mediaCount}) : '';
                    qhtml += '<div style="display:flex;align-items:flex-start;gap:6px;padding:5px 6px;background:var(--input-bg);border-radius:3px;margin-bottom:4px;font-size:11px;">'
                    + '<span style="flex:1;white-space:pre-wrap;word-break:break-word;">' + escapeHtml(itemText) + mediaTag + '</span>'
                    + '<button class="task-queue-delete-btn" data-index="' + i + '" style="background:none;border:none;color:var(--danger);cursor:pointer;font-size:13px;padding:0 2px;flex-shrink:0;" title="\uC0AD\uC81C">\u2715</button>'
                    + '</div>';
            }
            queueList.innerHTML = qhtml;
        }

        // \u2500\u2500\u2500 Task Queue Button Text (idle \u2192 \uC791\uC5C5 \uC2DC\uC791, running \u2192 \uC791\uC5C5 \uC608\uC57D) \u2500\u2500\u2500
        const btnEnqueue = document.getElementById('btnEnqueueTask');
        if (s.ralphState === 'idle') {
            btnEnqueue.innerHTML = t('start_task');
        } else {
            btnEnqueue.innerHTML = t('enqueue_task');
        }

        // PRD Changes
        updatePrdChangesPanel(s.prdChanges || []);

        // Logs
        updateLogPanel(s.recentLogs || []);

        // Quota
        updateQuotaPanel(s.quota || { connected: false, models: [] });
    }

    function updatePrdChangesPanel(changes) {
        const section = document.getElementById('prdChangesSection');
        const panel = document.getElementById('prdChangesPanel');
        if (!changes || changes.length === 0) {
            section.style.display = 'none';
            return;
        }
        section.style.display = '';
        let html = '';
        for (const c of changes) {
            html += '<div class="log-line log-warn">';
            html += '<strong>'+t('iteration_log', {iter: c.iteration})+'</strong> ';
            if (c.added && c.added.length > 0) {
                html += '<span style="color:var(--success)">'+t('added_log', {add: c.added.length})+'</span> ';
            }
            if (c.removed && c.removed.length > 0) {
                html += '<span style="color:var(--danger)">'+t('removed_log', {rem: c.removed.length})+'</span>';
            }
            html += '</div>';
            if (c.added) {
                for (const t of c.added) {
                    html += '<div class="log-line log-info" style="color:var(--success);padding-left:12px;">\u2795 ' + escapeHtml(t.substring(0, 50)) + '</div>';
                }
            }
            if (c.removed) {
                for (const t of c.removed) {
                    html += '<div class="log-line log-info" style="color:var(--danger);padding-left:12px;">\u2796 ' + escapeHtml(t.substring(0, 50)) + '</div>';
                }
            }
        }
        panel.innerHTML = html;
        panel.scrollTop = panel.scrollHeight;
    }

    function updateLogPanel(logs) {
        const panel = document.getElementById('logPanel');
        if (!logs || logs.length === 0) {
            panel.innerHTML = '<div class="log-empty">' + t('no_logs') + '</div>';
            return;
        }

        let html = '';
        for (const entry of logs) {
            const levelClass = 'log-' + (entry.level || 'info');
            const escapedMsg = escapeHtml(entry.msg);
            html += '<div class="log-line ' + levelClass + '">'
                + '<span class="log-time">' + escapeHtml(entry.time) + '</span>'
                + escapedMsg
                + '</div>';
        }
        panel.innerHTML = html;
        // Auto-scroll to bottom
        panel.scrollTop = panel.scrollHeight;
    }

    function escapeHtml(str) {
        if (!str) return '';
        return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    // \u2500\u2500\u2500 Quota Panel \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
    let quotaCountdownTimer = null;
    let lastQuotaModels = [];

    function updateQuotaPanel(quota) {
        const sectionEl = document.getElementById('quotaSection');
        const statusEl = document.getElementById('quotaStatus');
        const listEl = document.getElementById('quotaList');

        if (!quota.connected) {
            sectionEl.style.display = 'none';
            return;
        }

        const allModels = quota.models || [];
        // \uD604\uC7AC \uC0AC\uC6A9 \uC911\uC778 \uBAA8\uB378\uB9CC \uD544\uD130 (remaining < 1.0 = \uCFFC\uD0C0\uAC00 \uC18C\uBE44\uB41C \uBAA8\uB378)
        const models = allModels.filter(m => m.remaining < 1.0);

        if (allModels.length === 0) {
            sectionEl.style.display = 'none';
            return;
        }

        sectionEl.style.display = '';
        lastQuotaModels = allModels;

        if (models.length === 0) {
            statusEl.textContent = '';
            listEl.innerHTML = '<div class="quota-empty">'+t('no_models')+'</div>';
            return;
        }

        statusEl.textContent = '';

        let html = '';
        for (const m of models) {
            const pct = Math.round(m.remaining * 100);
            const level = pct > 40 ? 'ok' : pct > 20 ? 'caution' : pct > 5 ? 'warn' : pct > 0 ? 'critical' : 'empty';
            const colorVar = level === 'ok' ? 'success' : level === 'caution' ? 'warning' : 'danger';

            html += '<div class="quota-model">';
            // Row 1: \uBAA8\uB378\uBA85 + \uD37C\uC13C\uD2B8
            html += '<div class="quota-model-row1">';
            if (m.isGroup && m.members && m.members.length > 0) {
                const memberTooltip = m.members.map(n => escapeHtml(n)).join('&#10;');
                html += '<span class="quota-model-name" title="' + memberTooltip + '">'
                    + escapeHtml(m.label)
                    + ' <span style="opacity:0.5;font-size:10px;">(' + m.members.length + ')</span>'
                    + '</span>';
            } else {
                html += '<span class="quota-model-name" title="' + escapeHtml(m.label) + '">' + escapeHtml(m.label) + '</span>';
            }
            html += '<span class="quota-pct" style="color:var(--' + colorVar + ')">' + pct + '%</span>';
            html += '</div>';
            // Row 2: \uD504\uB85C\uADF8\uB808\uC2A4\uBC14
            html += '<div class="quota-model-row2">';
            html += '<div class="quota-bar"><div class="quota-bar-fill level-' + level + '" style="width:' + pct + '%"></div></div>';
            html += '</div>';

            if (m.resetTime) {
                html += '<div class="quota-reset" data-reset="' + escapeHtml(m.resetTime) + '">' + t('reset_calc') + '</div>';
            }
            html += '</div>';
        }
        listEl.innerHTML = html;

        // Start countdown updates
        updateResetCountdowns();
    }

    function updateResetCountdowns() {
        if (quotaCountdownTimer) clearInterval(quotaCountdownTimer);
        
        const tick = () => {
            const els = document.querySelectorAll('.quota-reset[data-reset]');
            if (els.length === 0) { clearInterval(quotaCountdownTimer); return; }
            const now = Date.now();
            els.forEach(el => {
                const resetStr = el.getAttribute('data-reset');
                const resetMs = new Date(resetStr).getTime();
                const diff = resetMs - now;
                if (diff <= 0) {
                    el.textContent = t('reset_done');
                } else {
                    const h = Math.floor(diff / 3600000);
                    const m = Math.floor((diff % 3600000) / 60000);
                    el.textContent = t('reset_eta', { h: h, m: m });
                }
            });
        };

        tick(); // immediate update
        quotaCountdownTimer = setInterval(tick, 60000);
    }

    // Request initial state
    vscodeApi.postMessage({ command: 'ready' });
</script>
</body>
</html>`
      );
    }
    module2.exports = { getSidebarHtml };
  }
});

// src/ralph/RalphSidebarProvider.js
var require_RalphSidebarProvider = __commonJS({
  "src/ralph/RalphSidebarProvider.js"(exports2, module2) {
    "use strict";
    var vscode2 = require("vscode");
    var { getSidebarHtml } = require_RalphSidebarHtml();
    var crypto = require("crypto");
    var fs2 = require("fs");
    var path2 = require("path");
    var RalphSidebarProvider = class {
      static viewType = "autoAntigravity.ralphSidebar";
      /**
       * @param {vscode.ExtensionContext} context
       * @param {Function} log
       */
      constructor(context, log2) {
        this._context = context;
        this._log = log2;
        this._view = null;
        this.ralphLoop = null;
        this.autoAccept = null;
        this.telemetryService = null;
        this.onToggleAutoAccept = null;
        this.onStartRalph = null;
        this.onStopRalph = null;
        this.onSelectTaskFile = null;
        this.onToggleTelegram = null;
        this.onSaveTelegramCred = null;
        this.telegramService = null;
        this._showTelegramCredForm = false;
        this._taskQueue = [];
        this._updateDebounceTimer = null;
        this._fsCache = /* @__PURE__ */ new Map();
        this._fsCacheTtl = 5e3;
      }
      /**
       * Called by VS Code when the webview view first becomes visible.
       * @param {vscode.WebviewView} webviewView
       */
      resolveWebviewView(webviewView, _context, _token) {
        this._view = webviewView;
        webviewView.webview.options = {
          enableScripts: true,
          localResourceRoots: [this._context.extensionUri]
        };
        webviewView.webview.html = this._getHtml(webviewView.webview);
        webviewView.webview.onDidReceiveMessage(async (message) => {
          switch (message.command) {
            case "toggleAutoAccept":
              if (this.onToggleAutoAccept) {
                await this.onToggleAutoAccept();
              }
              this.updateState();
              break;
            case "startRalph":
              if (this.onStartRalph)
                this.onStartRalph();
              break;
            case "stopRalph":
              if (this.onStopRalph)
                this.onStopRalph();
              break;
            case "selectTaskFile":
              if (this.onSelectTaskFile)
                this.onSelectTaskFile();
              break;
            case "openTaskFile": {
              const filePath = message.filePath;
              if (filePath) {
                try {
                  const doc = await vscode2.workspace.openTextDocument(filePath);
                  await vscode2.window.showTextDocument(doc, { preview: false });
                } catch (err) {
                  this._log(`[Sidebar] Failed to open task file: ${err.message}`);
                }
              }
              break;
            }
            case "setMaxIterations": {
              const config = vscode2.workspace.getConfiguration("autoAntigravity");
              await config.update("ralphLoop.maxIterations", message.value, vscode2.ConfigurationTarget.Global);
              this._log(`[Sidebar] Max iterations set to ${message.value}`);
              break;
            }
            case "setIterationDelay": {
              const config = vscode2.workspace.getConfiguration("autoAntigravity");
              await config.update("ralphLoop.iterationDelayMs", message.value, vscode2.ConfigurationTarget.Global);
              this._log(`[Sidebar] Iteration delay set to ${message.value}ms`);
              break;
            }
            case "toggleAllowPrdMod": {
              const config = vscode2.workspace.getConfiguration("autoAntigravity");
              const current = config.get("ralphLoop.allowPrdModification", false);
              await config.update("ralphLoop.allowPrdModification", !current, vscode2.ConfigurationTarget.Global);
              this._log(`[Sidebar] PRD modification: ${!current ? "ON" : "OFF"}`);
              this.updateState();
              break;
            }
            case "toggleAutoStart": {
              const config = vscode2.workspace.getConfiguration("autoAntigravity");
              const current = config.get("ralphLoop.autoStart", true);
              await config.update("ralphLoop.autoStart", !current, vscode2.ConfigurationTarget.Global);
              this._log(`[Sidebar] Auto Start: ${!current ? "ON" : "OFF"}`);
              this.updateState();
              break;
            }
            case "toggleAutoCommit": {
              const config = vscode2.workspace.getConfiguration("autoAntigravity");
              const current = config.get("ralphLoop.autoCommit", true);
              await config.update("ralphLoop.autoCommit", !current, vscode2.ConfigurationTarget.Global);
              this._log(`[Sidebar] Auto Commit: ${!current ? "ON" : "OFF"}`);
              this.updateState();
              break;
            }
            case "toggleAutoDeleteBranch": {
              const config = vscode2.workspace.getConfiguration("autoAntigravity");
              const current = config.get("ralphLoop.autoDeleteBranch", true);
              await config.update("ralphLoop.autoDeleteBranch", !current, vscode2.ConfigurationTarget.Global);
              this._log(`[Sidebar] Auto Delete Branch: ${!current ? "ON" : "OFF"}`);
              this.updateState();
              break;
            }
            case "toggleAutoPush": {
              const config = vscode2.workspace.getConfiguration("autoAntigravity");
              const current = config.get("ralphLoop.autoPush", false);
              await config.update("ralphLoop.autoPush", !current, vscode2.ConfigurationTarget.Global);
              this._log(`[Sidebar] Auto Push: ${!current ? "ON" : "OFF"}`);
              this.updateState();
              break;
            }
            case "toggleEnableCodeReview": {
              const config = vscode2.workspace.getConfiguration("autoAntigravity");
              const current = config.get("ralphLoop.enableCodeReview", false);
              await config.update("ralphLoop.enableCodeReview", !current, vscode2.ConfigurationTarget.Global);
              this._log(`[Sidebar] Enable Code Review: ${!current ? "ON" : "OFF"}`);
              this.updateState();
              break;
            }
            case "setCodeReviewModel": {
              const config = vscode2.workspace.getConfiguration("autoAntigravity");
              await config.update("codeReview.model", message.value, vscode2.ConfigurationTarget.Global);
              this._log(`[Sidebar] Code Review Model: ${message.value}`);
              this.updateState();
              break;
            }
            case "runCodeReviewNow": {
              if (this.ralphLoop) {
                const taskText = message.taskText || "\uB9C8\uC9C0\uB9C9 \uC791\uC5C5 \uB9AC\uBDF0";
                this._log(`[Sidebar] \uC218\uB3D9 \uCF54\uB4DC \uB9AC\uBDF0 \uC2E4\uD589: ${taskText.substring(0, 50)}`);
                this.ralphLoop.runCodeReview(taskText).catch((err) => {
                  this._log(`[Sidebar] \u274C \uCF54\uB4DC \uB9AC\uBDF0 \uC2E4\uD589 \uC5D0\uB7EC: ${err.message}`);
                });
              }
              break;
            }
            case "refreshQuota":
              if (this.telemetryService) {
                this.telemetryService.refresh();
              }
              break;
            case "generateSamplePrd": {
              const workspaceFolders = vscode2.workspace.workspaceFolders;
              if (!workspaceFolders || workspaceFolders.length === 0) {
                vscode2.window.showWarningMessage("\uC6CC\uD06C\uC2A4\uD398\uC774\uC2A4\uAC00 \uC5F4\uB824\uC788\uC9C0 \uC54A\uC2B5\uB2C8\uB2E4.");
                break;
              }
              const config = vscode2.workspace.getConfiguration("autoAntigravity");
              const taskFileName = config.get("ralphLoop.taskFile", "PRD.md");
              const rootPath = workspaceFolders[0].uri.fsPath;
              const prdPath = path2.join(rootPath, taskFileName);
              const sampleContent = [
                "# \uB784\uD504\uB8E8\uD504 \uD14C\uC2A4\uD2B8\uC6A9 \uC784\uC2DC PRD",
                "",
                "> **\uBAA9\uC801**: Ralph Loop\uC758 \uC21C\uCC28 \uC2E4\uD589, \uBCD1\uB82C \uC2E4\uD589, \uAC80\uC99D \uAE30\uB2A5\uC774 \uC815\uC0C1 \uB3D9\uC791\uD558\uB294\uC9C0 \uD14C\uC2A4\uD2B8",
                "",
                "---",
                "",
                "## \uC791\uC5C5 \uBAA9\uB85D",
                "",
                "### Step 1: \uC21C\uCC28 \uC791\uC5C5 \uD14C\uC2A4\uD2B8",
                '- [ ] \uC791\uC5C5 1-1: \uC6CC\uD06C\uC2A4\uD398\uC774\uC2A4 \uB8E8\uD2B8\uC5D0 `test-output/` \uB514\uB809\uD1A0\uB9AC\uB97C \uC0DD\uC131\uD558\uACE0, `test-output/sequential-1.txt` \uD30C\uC77C\uC5D0 "Step 1-1 \uC644\uB8CC" \uB0B4\uC6A9\uC744 \uC791\uC131.',
                '- [ ] \uC791\uC5C5 1-2: `test-output/sequential-2.txt` \uD30C\uC77C\uC5D0 "Step 1-2 \uC644\uB8CC" \uB0B4\uC6A9\uC744 \uC791\uC131. (`test-output/sequential-1.txt`\uAC00 \uC874\uC7AC\uD558\uB294\uC9C0 \uD655\uC778 \uD6C4 \uC9C4\uD589)',
                "- [ ] \uAC80\uC99D 1: `test-output/sequential-1.txt`\uC640 `test-output/sequential-2.txt` \uD30C\uC77C\uC774 \uBAA8\uB450 \uC874\uC7AC\uD558\uACE0 \uC62C\uBC14\uB978 \uB0B4\uC6A9\uC744 \uB2F4\uACE0 \uC788\uB294\uC9C0 \uD655\uC778.",
                "",
                "### Step 2: \uBCD1\uB82C \uC791\uC5C5 \uD14C\uC2A4\uD2B8",
                '- [ ] #parallel \uC791\uC5C5 2-1: `test-output/parallel-a.txt` \uD30C\uC77C\uC5D0 "\uBCD1\uB82C \uC791\uC5C5 A \uC644\uB8CC" \uB0B4\uC6A9\uC744 \uC791\uC131.',
                '- [ ] #parallel \uC791\uC5C5 2-2: `test-output/parallel-b.txt` \uD30C\uC77C\uC5D0 "\uBCD1\uB82C \uC791\uC5C5 B \uC644\uB8CC" \uB0B4\uC6A9\uC744 \uC791\uC131.',
                '- [ ] #parallel \uC791\uC5C5 2-3: `test-output/parallel-c.txt` \uD30C\uC77C\uC5D0 "\uBCD1\uB82C \uC791\uC5C5 C \uC644\uB8CC" \uB0B4\uC6A9\uC744 \uC791\uC131.',
                "- [ ] \uAC80\uC99D 2: `test-output/parallel-a.txt`, `test-output/parallel-b.txt`, `test-output/parallel-c.txt` \uD30C\uC77C\uC774 \uBAA8\uB450 \uC874\uC7AC\uD558\uACE0 \uC62C\uBC14\uB978 \uB0B4\uC6A9\uC744 \uB2F4\uACE0 \uC788\uB294\uC9C0 \uD655\uC778.(\uD30C\uC77C\uC774 \uC5C6\uB2E4\uBA74 \uC5D0\uB7EC\uC774\uBBC0\uB85C \uD30C\uC77C\uC744 \uC784\uC758\uB85C \uC0DD\uC131\uD558\uC9C0 \uB9C8\uB77C.)",
                "",
                "### Step 3: \uC815\uB9AC",
                "- [ ] \uC791\uC5C5 3-1: `test-output/` \uB514\uB809\uD1A0\uB9AC\uC640 \uADF8 \uC548\uC758 \uBAA8\uB4E0 \uD30C\uC77C\uC744 \uC0AD\uC81C\uD558\uC5EC \uD14C\uC2A4\uD2B8 \uD754\uC801\uC744 \uC815\uB9AC.",
                "- [ ] \uAC80\uC99D 3: `test-output/` \uB514\uB809\uD1A0\uB9AC\uAC00 \uB354 \uC774\uC0C1 \uC874\uC7AC\uD558\uC9C0 \uC54A\uB294\uC9C0 \uD655\uC778.",
                "",
                "---",
                "",
                "## \uAC01 \uB2E8\uACC4\uBCC4 \uC791\uC5C5 \uC911 \uD544\uC694\uD558\uB2E4\uBA74 PRD\uC5D0 \uB0B4\uC6A9\uC744 \uCD94\uAC00\uD558\uAC70\uB098 \uBCC0\uACBD\uD574\uB77C.",
                ""
              ].join("\n");
              const doWrite = async () => {
                try {
                  fs2.writeFileSync(prdPath, sampleContent, "utf8");
                  const doc = await vscode2.workspace.openTextDocument(prdPath);
                  await vscode2.window.showTextDocument(doc, { preview: false });
                  this._log(`[Sidebar] Sample PRD created: ${taskFileName}`);
                  vscode2.window.showInformationMessage(`\uC0D8\uD50C PRD\uAC00 \uC0DD\uC131\uB418\uC5C8\uC2B5\uB2C8\uB2E4: ${taskFileName}`);
                } catch (err) {
                  this._log(`[Sidebar] Failed to create sample PRD: ${err.message}`);
                  vscode2.window.showErrorMessage(`PRD \uC0DD\uC131 \uC2E4\uD328: ${err.message}`);
                }
              };
              if (fs2.existsSync(prdPath)) {
                const answer = await vscode2.window.showWarningMessage(
                  `${taskFileName} \uD30C\uC77C\uC774 \uC774\uBBF8 \uC874\uC7AC\uD569\uB2C8\uB2E4. \uB36E\uC5B4\uC4F0\uC2DC\uACA0\uC2B5\uB2C8\uAE4C?`,
                  { modal: true },
                  "\uB36E\uC5B4\uC4F0\uAE30"
                );
                if (answer === "\uB36E\uC5B4\uC4F0\uAE30") {
                  await doWrite();
                }
              } else {
                await doWrite();
              }
              break;
            }
            case "toggleTelegramDetail": {
              if (this.telegramService) {
                const newVal = !this.telegramService.detailedNotification;
                this.telegramService.detailedNotification = newVal;
                await this._context.globalState.update("autoAntigravity.telegramDetailedNotification", newVal);
                this._log(`[Sidebar] Telegram detailed notification: ${newVal ? "ON" : "OFF"}`);
              }
              this.updateState();
              break;
            }
            case "toggleTelegram": {
              const hasCred = !!(this.telegramService && this.telegramService.botToken && this.telegramService.chatId) || (() => {
                const c = this._getEnvTelegramCreds();
                return !!(c.botToken && c.chatId);
              })();
              if (!hasCred) {
                this._showTelegramCredForm = true;
                this.updateState();
              } else {
                if (this.onToggleTelegram)
                  await this.onToggleTelegram();
                this.updateState();
              }
              break;
            }
            case "saveTelegramCred": {
              const { botToken, chatId } = message;
              if (botToken && chatId && this.onSaveTelegramCred) {
                await this.onSaveTelegramCred(botToken, chatId);
              }
              this._showTelegramCredForm = false;
              this.updateState();
              break;
            }
            case "setWritePrdWorkspace": {
              const folders = vscode2.workspace.workspaceFolders;
              if (!folders || folders.length === 0) {
                vscode2.window.showWarningMessage("\uC6CC\uD06C\uC2A4\uD398\uC774\uC2A4\uAC00 \uC5F4\uB824\uC788\uC9C0 \uC54A\uC2B5\uB2C8\uB2E4.");
                break;
              }
              const targetDir = path2.join(folders[0].uri.fsPath, ".agent", "workflows");
              const targetPath = path2.join(targetDir, "write-prd.md");
              const templateContent = [
                "---",
                "description: PRD(\uC791\uC5C5 \uBAA9\uB85D) \uC791\uC131 \uD6C4 AutoAntigravity Ralph Loop \uC791\uC5C5 \uD30C\uC77C\uB85C \uC790\uB3D9 \uC801\uC6A9",
                "---",
                "",
                "# PRD \uC791\uC131 \uC6CC\uD06C\uD50C\uB85C\uC6B0",
                "",
                "\uC774 \uC6CC\uD06C\uD50C\uB85C\uC6B0\uB294 AI \uC5D0\uC774\uC804\uD2B8\uAC00 PRD\uB97C \uC791\uC131\uD558\uC5EC AutoAntigravity Ralph Loop\uC758 \uC791\uC5C5 \uD30C\uC77C\uB85C \uC989\uC2DC \uC801\uC6A9\uD558\uB294 \uACFC\uC815\uC744 \uC548\uB0B4\uD569\uB2C8\uB2E4.",
                "",
                "## \uC0AC\uC804 \uC870\uAC74",
                "",
                "- AutoAntigravity \uD50C\uB7EC\uADF8\uC778\uC774 \uC124\uCE58\uB418\uC5B4 \uC788\uC5B4\uC57C \uD569\uB2C8\uB2E4.",
                "- `autoAntigravity.ralphLoop.autoStart` \uC124\uC815\uC774 `true`\uC77C \uACBD\uC6B0, PRD \uC800\uC7A5 \uC989\uC2DC Ralph Loop\uAC00 \uC790\uB3D9 \uC2DC\uC791\uB429\uB2C8\uB2E4.",
                "",
                "## PRD \uC791\uC131 \uADDC\uCE59",
                "",
                "1. **\uD30C\uC77C \uACBD\uB85C**: \uC6CC\uD06C\uC2A4\uD398\uC774\uC2A4 \uB8E8\uD2B8\uC758 `PRD.md` (\uC124\uC815\uC5D0\uC11C \uBCC0\uACBD \uAC00\uB2A5: `autoAntigravity.ralphLoop.taskFile`)",
                "2. **\uCCB4\uD06C\uBC15\uC2A4 \uD615\uC2DD \uD544\uC218**: Ralph Loop\uC758 `TaskFileManager`\uB294 `- [ ]` / `- [x]` \uD328\uD134\uB9CC \uC778\uC2DD\uD569\uB2C8\uB2E4.",
                "3. **\uC791\uC5C5 \uBD84\uD574**: \uD070 \uC791\uC5C5\uC740 \uC801\uB2F9\uD788 \uC791\uC740 \uD558\uC704 \uC791\uC5C5\uC73C\uB85C \uBD84\uB9AC\uD558\uC138\uC694 (\uC608: Step 3-1, 3-2, ...).",
                "   - **\uB2E8\uC77C \uD30C\uC77C \uC218\uC815\uC774\uAC70\uB098 \uB17C\uB9AC\uC801\uC73C\uB85C \uBC00\uC811\uD55C 2~3\uAC1C \uBCC0\uACBD\uC740 \uD558\uB098\uC758 Step\uC73C\uB85C \uBB36\uC744 \uAC83** (\uC608: \uAC19\uC740 \uD074\uB798\uC2A4\uC758 \uBA54\uC11C\uB4DC \uCD94\uAC00 + \uD574\uB2F9 \uBA54\uC11C\uB4DC \uD638\uCD9C\uBD80 \uC218\uC815\uC740 \uD55C Step)",
                "   - **\uAC80\uC99D/\uBE4C\uB4DC \uB4F1 5\uBD84 \uC774\uB0B4 \uC644\uB8CC \uAC00\uB2A5\uD55C \uC791\uC5C5\uC740 \uBCC4\uB3C4 Step\uC73C\uB85C \uBD84\uB9AC\uD558\uC9C0 \uB9D0\uACE0 \uC774\uC804 Step\uC758 \uAC80\uC99D \uD56D\uBAA9\uC73C\uB85C \uD3EC\uD568\uD560 \uAC83**",
                "   - **1~5\uC904 \uC218\uC815\uB9CC\uC73C\uB85C \uB05D\uB098\uB294 \uC791\uC5C5\uC744 \uB3C5\uB9BD Step\uC73C\uB85C \uB9CC\uB4E4\uC9C0 \uB9D0 \uAC83**",
                "4. **\uAC01 Step \uB05D\uC5D0 \uAC80\uC99D \uD56D\uBAA9**\uC744 \uD3EC\uD568\uD558\uC138\uC694.",
                "5. **\uB9C8\uC9C0\uB9C9 \uC904**\uC5D0 \uBC18\uB4DC\uC2DC \uB2E4\uC74C\uC744 \uD3EC\uD568\uD558\uC138\uC694:",
                "   ```",
                "   ## \uAC01 \uB2E8\uACC4\uBCC4 \uC791\uC5C5 \uC911 \uD544\uC694\uD558\uB2E4\uBA74 PRD\uC5D0 \uB0B4\uC6A9\uC744 \uCD94\uAC00\uD558\uAC70\uB098 \uBCC0\uACBD\uD574\uB77C.",
                "   ```",
                "",
                "## \uBCD1\uB82C \uC791\uC5C5 (`#parallel` \uD0DC\uADF8)",
                "",
                "**\uC774\uC804 \uC791\uC5C5 \uC644\uB8CC\uC640 \uBB34\uAD00\uD558\uAC8C \uB3C5\uB9BD\uC801\uC73C\uB85C \uC2E4\uD589 \uAC00\uB2A5\uD55C \uC791\uC5C5**\uC5D0\uB294 `#parallel` \uD0DC\uADF8\uB97C \uBD99\uC785\uB2C8\uB2E4.",
                "Ralph Loop\uAC00 \uC774 \uD0DC\uADF8\uB97C \uC778\uC2DD\uD558\uC5EC \uB3C5\uB9BD\uC801\uC778 git worktree\uC5D0\uC11C \uB3D9\uC2DC\uC5D0 \uC2E4\uD589\uD569\uB2C8\uB2E4.",
                "",
                "### \uBB38\uBC95",
                "",
                "```markdown",
                "- [ ] #parallel \uC791\uC5C5 \uC124\uBA85",
                "```",
                "",
                "### \uADDC\uCE59",
                "",
                "1. **\uC5F0\uC18D\uB41C `#parallel` \uD56D\uBAA9**\uC774 \uD558\uB098\uC758 \uBCD1\uB82C \uADF8\uB8F9\uC744 \uD615\uC131\uD569\uB2C8\uB2E4.",
                "2. \uBCD1\uB82C \uADF8\uB8F9 \uC0AC\uC774\uC5D0 \uC77C\uBC18 \uC791\uC5C5\uC774 \uB07C\uC5B4 \uC788\uC73C\uBA74 **\uBCC4\uAC1C\uC758 \uADF8\uB8F9**\uC73C\uB85C \uAD6C\uBD84\uB429\uB2C8\uB2E4.",
                "3. **\uC11C\uB85C \uB2E4\uB978 \uD30C\uC77C\uC744 \uC218\uC815\uD558\uB294 \uC791\uC5C5**\uC5D0 \uC0AC\uC6A9\uD558\uC138\uC694 \u2014 \uAC19\uC740 \uD30C\uC77C\uC744 \uC218\uC815\uD558\uBA74 \uBA38\uC9C0 \uCDA9\uB3CC\uC774 \uBC1C\uC0DD\uD569\uB2C8\uB2E4.",
                "",
                "### AI \uD310\uB2E8 \uAE30\uC900",
                "",
                "AI\uAC00 `#parallel` \uD0DC\uADF8\uB97C \uBD99\uC77C \uB54C \uACE0\uB824\uD560 \uC0AC\uD56D:",
                "- \u2705 \uC11C\uB85C \uB2E4\uB978 \uBAA8\uB4C8/\uD30C\uC77C\uC744 \uC218\uC815\uD558\uB294 \uC791\uC5C5",
                "- \u2705 \uC11C\uB85C \uC758\uC874\uC131\uC774 \uC5C6\uB294 \uB3C5\uB9BD\uC801 \uC791\uC5C5",
                "- \u274C \uC774\uC804 \uC791\uC5C5\uC758 \uACB0\uACFC\uBB3C\uC5D0 \uC758\uC874\uD558\uB294 \uC791\uC5C5",
                "- \u274C \uAC19\uC740 \uD30C\uC77C\uC744 \uB3D9\uC2DC\uC5D0 \uC218\uC815\uD574\uC57C \uD558\uB294 \uC791\uC5C5",
                "",
                "## PRD \uD15C\uD50C\uB9BF",
                "",
                "```markdown",
                "# [\uD504\uB85C\uC81D\uD2B8/\uAE30\uB2A5 \uC774\uB984] PRD",
                "",
                "> **\uBAA9\uC801**: [\uC774 PRD\uC758 \uBAA9\uC801\uC744 \uAC04\uB7B5\uD788 \uC124\uBA85]",
                "",
                "---",
                "",
                "## \uC791\uC5C5 \uBAA9\uB85D",
                "",
                "### Step 1: [\uB2E8\uACC4 \uC81C\uBAA9]",
                "- [ ] \uC791\uC5C5 1-1: [\uAD6C\uCCB4\uC801\uC778 \uC791\uC5C5 \uC124\uBA85]",
                "- [ ] \uC791\uC5C5 1-2: [\uAD6C\uCCB4\uC801\uC778 \uC791\uC5C5 \uC124\uBA85]",
                "- [ ] \uAC80\uC99D 1: [\uC774 \uB2E8\uACC4\uC758 \uAC80\uC99D \uBC29\uBC95]",
                "",
                "### Step 2: [\uB3C5\uB9BD\uC801 \uC791\uC5C5\uB4E4]",
                "- [ ] #parallel \uC791\uC5C5 2-1: [\uB3C5\uB9BD\uC801\uC778 \uC791\uC5C5 A]",
                "- [ ] #parallel \uC791\uC5C5 2-2: [\uB3C5\uB9BD\uC801\uC778 \uC791\uC5C5 B]",
                "- [ ] #parallel \uC791\uC5C5 2-3: [\uB3C5\uB9BD\uC801\uC778 \uC791\uC5C5 C]",
                "- [ ] \uAC80\uC99D 2: [\uBCD1\uB82C \uC791\uC5C5 \uD1B5\uD569 \uAC80\uC99D]",
                "",
                "### Step 3: [\uB2E8\uACC4 \uC81C\uBAA9]",
                "- [ ] \uC791\uC5C5 3-1: [\uAD6C\uCCB4\uC801\uC778 \uC791\uC5C5 \uC124\uBA85]",
                "- [ ] \uAC80\uC99D 3: [\uC774 \uB2E8\uACC4\uC758 \uAC80\uC99D \uBC29\uBC95]",
                "",
                "---",
                "",
                "## \uAC01 \uB2E8\uACC4\uBCC4 \uC791\uC5C5 \uC911 \uD544\uC694\uD558\uB2E4\uBA74 PRD\uC5D0 \uB0B4\uC6A9\uC744 \uCD94\uAC00\uD558\uAC70\uB098 \uBCC0\uACBD\uD574\uB77C.",
                "```",
                "",
                "## \uC2E4\uD589 \uB2E8\uACC4",
                "",
                "// turbo-all",
                "",
                "1. \uC0AC\uC6A9\uC790\uC758 \uC694\uAD6C\uC0AC\uD56D\uC744 \uBD84\uC11D\uD558\uACE0 \uC704 \uD15C\uD50C\uB9BF\uC5D0 \uB530\uB77C PRD\uB97C \uC791\uC131\uD569\uB2C8\uB2E4.",
                "2. \uC6CC\uD06C\uC2A4\uD398\uC774\uC2A4 \uB8E8\uD2B8\uC5D0 `PRD.md`\uB85C \uC800\uC7A5\uD569\uB2C8\uB2E4.",
                "",
                "## \uC8FC\uC758\uC0AC\uD56D",
                "",
                "- `- [x]` \uC644\uB8CC \uB9C8\uD0B9\uC740 **\uC9C1\uC811 \uD558\uC9C0 \uB9C8\uC138\uC694** \u2014 Ralph Loop\uAC00 \uC790\uB3D9\uC73C\uB85C \uAD00\uB9AC\uD569\uB2C8\uB2E4.",
                "- `progress.txt`\uB294 \uC218\uC815\uD558\uC9C0 \uB9C8\uC138\uC694 \u2014 ProgressTracker\uAC00 \uAD00\uB9AC\uD569\uB2C8\uB2E4.",
                "- \uC774\uBBF8 \uC644\uB8CC\uB41C \uC791\uC5C5\uC740 \uC218\uC815\uD558\uC9C0 \uB9C8\uC138\uC694.",
                "- `#parallel` \uD0DC\uADF8\uB294 **\uBC18\uB4DC\uC2DC \uC11C\uB85C \uB3C5\uB9BD\uC801\uC778 \uC791\uC5C5\uC5D0\uB9CC** \uC0AC\uC6A9\uD558\uC138\uC694.",
                ""
              ].join("\n");
              const writeTemplate = async () => {
                try {
                  fs2.mkdirSync(targetDir, { recursive: true });
                  fs2.writeFileSync(targetPath, templateContent, "utf8");
                  this._log(`[Sidebar] write-prd workflow created: ${targetPath}`);
                  vscode2.window.showInformationMessage(`write-prd \uC6CC\uD06C\uD50C\uB85C\uC6B0\uAC00 \uC0DD\uC131\uB418\uC5C8\uC2B5\uB2C8\uB2E4: ${targetPath}`);
                  const doc = await vscode2.workspace.openTextDocument(targetPath);
                  await vscode2.window.showTextDocument(doc, { preview: false });
                } catch (err) {
                  this._log(`[Sidebar] Failed to create write-prd workflow: ${err.message}`);
                  vscode2.window.showErrorMessage(`write-prd \uC6CC\uD06C\uD50C\uB85C\uC6B0 \uC0DD\uC131 \uC2E4\uD328: ${err.message}`);
                }
                this.updateState();
              };
              if (fs2.existsSync(targetPath)) {
                const answer = await vscode2.window.showWarningMessage(
                  `write-prd.md \uD30C\uC77C\uC774 \uC774\uBBF8 \uC874\uC7AC\uD569\uB2C8\uB2E4. \uB36E\uC5B4\uC4F0\uC2DC\uACA0\uC2B5\uB2C8\uAE4C?`,
                  { modal: true },
                  "\uB36E\uC5B4\uC4F0\uAE30"
                );
                if (answer === "\uB36E\uC5B4\uC4F0\uAE30") {
                  await writeTemplate();
                }
              } else {
                await writeTemplate();
              }
              break;
            }
            case "enqueueTask": {
              const text = message.text;
              if (text) {
                const isIdle = this.ralphLoop && !this.ralphLoop.isBusy();
                if (isIdle) {
                  this._log(`[Sidebar] \u{1F680} \uB3C5\uB9BD \uC791\uC5C5 \uC2E4\uD589 (idle): ${text.substring(0, 50)}...`);
                  this.ralphLoop.runStandaloneTask(text).then(() => {
                    this._log(`[Sidebar] \u2705 \uB3C5\uB9BD \uC791\uC5C5 \uC644\uB8CC`);
                    this.updateState();
                  }).catch((err) => {
                    this._log(`[Sidebar] \u274C \uB3C5\uB9BD \uC791\uC5C5 \uC2E4\uD328: ${err.message}`);
                    this.updateState();
                  });
                } else {
                  this._taskQueue.push({ text, mediaPaths: [] });
                  this._log(`[Sidebar] Task enqueued: ${text.substring(0, 50)}...`);
                }
              }
              this.updateState();
              break;
            }
            case "dequeueTask": {
              const idx = message.index;
              if (typeof idx === "number" && idx >= 0 && idx < this._taskQueue.length) {
                const removed = this._taskQueue.splice(idx, 1);
                this._log(`[Sidebar] Task dequeued: ${removed[0].text.substring(0, 50)}...`);
              }
              this.updateState();
              break;
            }
            case "ready":
              this.updateState();
              break;
          }
        });
        webviewView.onDidChangeVisibility(() => {
          if (webviewView.visible) {
            this.updateState();
          }
        });
      }
      /**
       * Send the current state to the webview (debounced)
       */
      updateState() {
        if (!this._view || !this._view.visible)
          return;
        if (this._updateDebounceTimer)
          return;
        this._updateDebounceTimer = setTimeout(() => {
          this._updateDebounceTimer = null;
          this._sendState();
        }, 300);
      }
      /** Cached fs.existsSync with TTL */
      _cachedExistsSync(filePath) {
        if (!filePath)
          return false;
        const cached = this._fsCache.get(filePath);
        if (cached && Date.now() < cached.expiry)
          return cached.value;
        const result = fs2.existsSync(filePath);
        this._fsCache.set(filePath, { value: result, expiry: Date.now() + this._fsCacheTtl });
        return result;
      }
      /** Actually send the current state to the webview */
      _sendState() {
        if (!this._view || !this._view.visible)
          return;
        const config = vscode2.workspace.getConfiguration("autoAntigravity");
        const state = {
          version: this._context.extension.packageJSON.version || "unknown",
          autoAcceptEnabled: this.autoAccept ? this.autoAccept.isEnabled : false,
          ralphState: this.ralphLoop ? this.ralphLoop.isBusy() ? "running" : this.ralphLoop.getState() : "idle",
          currentIteration: this.ralphLoop ? this.ralphLoop.currentIteration : 0,
          maxIterations: config.get("ralphLoop.maxIterations", 50),
          iterationDelay: config.get("ralphLoop.iterationDelayMs", 1500),
          allowPrdModification: config.get("ralphLoop.allowPrdModification", false),
          autoStart: config.get("ralphLoop.autoStart", true),
          autoCommit: config.get("ralphLoop.autoCommit", true),
          autoDeleteBranch: config.get("ralphLoop.autoDeleteBranch", true),
          enableCodeReview: config.get("ralphLoop.enableCodeReview", false),
          codeReviewModel: config.get("codeReview.model", "flash"),
          autoPush: config.get("ralphLoop.autoPush", false),
          taskFile: this.ralphLoop && this.ralphLoop.taskManager ? this.ralphLoop.taskManager.getTaskFile() : null,
          taskFileExists: (() => {
            const tf = this.ralphLoop && this.ralphLoop.taskManager ? this.ralphLoop.taskManager.getTaskFile() : null;
            return this._cachedExistsSync(tf);
          })(),
          progress: this.ralphLoop && this.ralphLoop.taskManager ? this.ralphLoop.taskManager.getProgress() : { total: 0, completed: 0, remaining: 0 },
          // 로그, 에러, PRD 변경 정보
          recentLogs: this.ralphLoop ? this.ralphLoop.getRecentLogs(30) : [],
          lastError: this.ralphLoop ? this.ralphLoop.lastError : null,
          consecutiveErrors: this.ralphLoop ? this.ralphLoop.consecutiveErrors : 0,
          prdChanges: this.ralphLoop ? this.ralphLoop.getPrdChanges() : [],
          // 텔레메트리
          quota: this.telemetryService ? this.telemetryService.getData() : { connected: false, models: [] },
          // 텔레그램 상태
          telegramConnected: !!(this.telegramService && this.telegramService.isConnected && this.telegramService.isConnected()),
          telegramDetailedNotification: !!(this.telegramService && this.telegramService.detailedNotification),
          telegramHasCred: !!(this.telegramService && this.telegramService.botToken && this.telegramService.chatId) || (() => {
            const c = this._getEnvTelegramCreds();
            return !!(c.botToken && c.chatId);
          })(),
          showTelegramCredForm: this._showTelegramCredForm || false,
          // write-prd 워크플로우 존재 여부
          hasWritePrdWorkspace: (() => {
            const folders = vscode2.workspace.workspaceFolders;
            if (!folders || folders.length === 0)
              return false;
            return this._cachedExistsSync(path2.join(folders[0].uri.fsPath, ".agent", "workflows", "write-prd.md"));
          })(),
          // 작업 큐
          taskQueue: this._taskQueue.slice()
        };
        this._view.webview.postMessage({ command: "updateState", state });
      }
      /**
       * Read TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID from workspace .env file.
       * Used as fallback when telegramService is null (disconnected).
       * @returns {{ botToken: string, chatId: string }}
       */
      _getEnvTelegramCreds() {
        let botToken = "";
        let chatId = "";
        const folders = vscode2.workspace.workspaceFolders;
        if (folders && folders.length > 0) {
          const envPath = path2.join(folders[0].uri.fsPath, ".env");
          if (fs2.existsSync(envPath)) {
            const content = fs2.readFileSync(envPath, "utf-8");
            for (const line of content.split("\n")) {
              const trimmed = line.trim();
              if (trimmed.startsWith("TELEGRAM_BOT_TOKEN=")) {
                botToken = trimmed.substring("TELEGRAM_BOT_TOKEN=".length).trim();
              } else if (trimmed.startsWith("TELEGRAM_CHAT_ID=")) {
                chatId = trimmed.substring("TELEGRAM_CHAT_ID=".length).trim();
              }
            }
          }
        }
        return { botToken, chatId };
      }
      /**
       * Generate the HTML for the sidebar webview
       */
      _getHtml(webview) {
        return getSidebarHtml(webview, vscode2.env.language);
      }
    };
    module2.exports = { RalphSidebarProvider };
  }
});

// src/telemetry/TelemetryService.js
var require_TelemetryService = __commonJS({
  "src/telemetry/TelemetryService.js"(exports2, module2) {
    "use strict";
    var https = require("https");
    var { exec } = require("child_process");
    var { promisify } = require("util");
    var { platform } = require("os");
    var execAsync = promisify(exec);
    var TelemetryService = class {
      constructor(log2) {
        this._log = log2 || (() => {
        });
        this._uplink = { connected: false, port: null, token: null };
        this._cachedBeacon = null;
        this._models = [];
        this._pollTimer = null;
        this._listeners = [];
        this._isConnecting = false;
        this._baseIntervalSec = 90;
        this._consecutiveFailures = 0;
        this._maxBackoffSec = 600;
      }
      // ─── Public API ──────────────────────────────────────────────────
      /** Subscribe to quota updates. Returns unsubscribe function. */
      onUpdate(callback) {
        this._listeners.push(callback);
        return () => {
          this._listeners = this._listeners.filter((cb) => cb !== callback);
        };
      }
      /** Get current data snapshot */
      getData() {
        return {
          connected: this._uplink.connected,
          models: this._models
        };
      }
      /** Start periodic polling */
      startPolling(intervalSec = 90) {
        this.stopPolling();
        this._baseIntervalSec = intervalSec;
        this._consecutiveFailures = 0;
        this._log("[Telemetry] Polling started (every " + intervalSec + "s)");
        this._pollTimer = setTimeout(() => this._pollCycle(), 3e3);
      }
      /** Stop periodic polling */
      stopPolling() {
        if (this._pollTimer) {
          clearTimeout(this._pollTimer);
          this._pollTimer = null;
        }
      }
      /** Internal poll cycle with adaptive interval */
      async _pollCycle() {
        this._pollTimer = null;
        await this._connectAndFetch();
        const interval = this._uplink.connected ? this._baseIntervalSec : Math.min(this._baseIntervalSec * Math.pow(2, this._consecutiveFailures), this._maxBackoffSec);
        this._pollTimer = setTimeout(() => this._pollCycle(), interval * 1e3);
      }
      /** Manual refresh */
      async refresh() {
        return this._connectAndFetch();
      }
      /** Cleanup */
      dispose() {
        this.stopPolling();
        this._listeners = [];
      }
      // ─── Internal ────────────────────────────────────────────────────
      async _connectAndFetch() {
        if (this._isConnecting)
          return;
        this._isConnecting = true;
        try {
          if (!this._uplink.connected) {
            const ok = await this._establishUplink();
            if (!ok) {
              this._consecutiveFailures++;
              this._emit();
              return;
            }
          }
          const data = await this._fetchUserStatus();
          if (data) {
            this._models = this._parseModels(data);
            this._uplink.connected = true;
            this._consecutiveFailures = 0;
          } else {
            this._uplink.connected = false;
            this._consecutiveFailures++;
          }
          this._emit();
        } catch (err) {
          this._log("[Telemetry] Error: " + err.message);
          this._uplink.connected = false;
          this._consecutiveFailures++;
          this._emit();
        } finally {
          this._isConnecting = false;
        }
      }
      _emit() {
        const data = this.getData();
        for (const cb of this._listeners) {
          try {
            cb(data);
          } catch (e) {
          }
        }
      }
      /** Find language_server process and extract CSRF token (with caching) */
      async _establishUplink() {
        try {
          if (this._cachedBeacon) {
            const { pid, token } = this._cachedBeacon;
            if (this._uplink.port) {
              const stillAlive = await this._probePort(this._uplink.port, token);
              if (stillAlive) {
                this._uplink = { connected: true, port: this._uplink.port, token };
                return true;
              }
            }
            const ports2 = await this._getListeningPorts(pid);
            for (const port of ports2) {
              const ok = await this._probePort(port, token);
              if (ok) {
                this._log("[Telemetry] Reconnected on port " + port + " (cached PID)");
                this._uplink = { connected: true, port, token };
                return true;
              }
            }
            this._log("[Telemetry] Cached beacon stale, re-discovering...");
            this._cachedBeacon = null;
          }
          const beacon = await this._findBeacon();
          if (!beacon) {
            this._log("[Telemetry] language_server not found");
            this._uplink = { connected: false, port: null, token: null };
            return false;
          }
          const ports = await this._getListeningPorts(beacon.pid);
          if (ports.length === 0) {
            this._log("[Telemetry] No listening ports found for PID " + beacon.pid);
            this._uplink = { connected: false, port: null, token: null };
            return false;
          }
          for (const port of ports) {
            const ok = await this._probePort(port, beacon.token);
            if (ok) {
              this._log("[Telemetry] Connected on port " + port);
              this._uplink = { connected: true, port, token: beacon.token };
              this._cachedBeacon = beacon;
              return true;
            }
          }
          this._log("[Telemetry] Could not find active API port");
          this._uplink = { connected: false, port: null, token: null };
          return false;
        } catch (err) {
          this._log("[Telemetry] Uplink error: " + err.message);
          this._uplink = { connected: false, port: null, token: null };
          return false;
        }
      }
      /** Find the language_server process and extract PID + CSRF token */
      async _findBeacon() {
        const os2 = platform();
        let output;
        try {
          if (os2 === "win32") {
            const { stdout } = await execAsync(
              `powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object {$_.Name -like '*language_server*'} | Select-Object ProcessId,CommandLine | ConvertTo-Json"`,
              { timeout: 8e3 }
            );
            output = stdout;
          } else {
            const { stdout } = await execAsync(
              "ps -axo pid,args | grep -i language_server | grep -v grep",
              { timeout: 8e3 }
            );
            output = stdout;
          }
        } catch {
          return null;
        }
        return this._extractBeacon(output, os2);
      }
      _extractBeacon(raw, os2) {
        if (!raw || !raw.trim())
          return null;
        const tokenRegex = /--csrf[_-]?token[=\s]+([a-f0-9-]+)/ig;
        const findToken = (text) => {
          tokenRegex.lastIndex = 0;
          let match, token = null;
          while ((match = tokenRegex.exec(text)) !== null) {
            if (match[1] && /^[a-f0-9-]+$/i.test(match[1])) {
              token = match[1];
            }
          }
          return token;
        };
        if (os2 === "win32") {
          try {
            const data = JSON.parse(raw);
            const procs = Array.isArray(data) ? data : [data];
            for (const proc of procs) {
              const cmdLine = typeof proc.CommandLine === "string" ? proc.CommandLine : "";
              const token = findToken(cmdLine);
              const pid = Number(proc.ProcessId);
              if (token && pid > 0) {
                return { pid, token };
              }
            }
          } catch {
            return null;
          }
        } else {
          const lines = raw.trim().split("\n");
          for (const line of lines) {
            const token = findToken(line);
            if (!token)
              continue;
            const pidMatch = line.trim().match(/^(\d+)/);
            if (pidMatch) {
              const pid = parseInt(pidMatch[1], 10);
              if (pid > 0)
                return { pid, token };
            }
          }
        }
        return null;
      }
      /** Get TCP listening ports for a PID */
      async _getListeningPorts(pid) {
        const os2 = platform();
        let output;
        try {
          if (os2 === "win32") {
            const { stdout } = await execAsync(
              `powershell -NoProfile -Command "Get-NetTCPConnection -OwningProcess ${pid} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty LocalPort"`,
              { timeout: 5e3 }
            );
            output = stdout;
          } else if (os2 === "darwin") {
            const { stdout } = await execAsync(
              `lsof -iTCP -sTCP:LISTEN -a -p ${pid} -Fn 2>/dev/null | grep '^n' | sed 's/n\\*://'`,
              { timeout: 5e3 }
            );
            output = stdout;
          } else {
            const { stdout } = await execAsync(
              `ss -tlnp 2>/dev/null | grep -F "pid=${pid}," | awk '{print $4}' | rev | cut -d: -f1 | rev`,
              { timeout: 5e3 }
            );
            output = stdout;
          }
        } catch {
          return [];
        }
        const ports = /* @__PURE__ */ new Set();
        for (const line of output.split("\n")) {
          const port = parseInt(line.trim(), 10);
          if (port > 0 && port < 65536)
            ports.add(port);
        }
        return Array.from(ports).sort((a, b) => a - b).slice(0, 32);
      }
      /** Probe a port to verify it's the language server API */
      _probePort(port, token) {
        return new Promise((resolve) => {
          const payload = JSON.stringify({
            context: { properties: { ide: "antigravity" } }
          });
          const req = https.request({
            hostname: "127.0.0.1",
            port,
            path: "/exa.language_server_pb.LanguageServerService/GetUnleashData",
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Connect-Protocol-Version": "1",
              "X-Codeium-Csrf-Token": token
            },
            rejectUnauthorized: false,
            timeout: 3e3
          }, (res) => {
            let data = "";
            res.on("data", (chunk) => {
              data += chunk;
              if (data.length > 64 * 1024) {
                res.destroy();
                resolve(false);
              }
            });
            res.on("end", () => resolve(res.statusCode === 200));
            res.on("error", () => resolve(false));
          });
          req.on("error", () => resolve(false));
          req.on("timeout", () => {
            req.destroy();
            resolve(false);
          });
          req.write(payload);
          req.end();
        });
      }
      /** Fetch user status from the language server */
      _fetchUserStatus() {
        return new Promise((resolve) => {
          const { port, token } = this._uplink;
          if (!port || !token) {
            resolve(null);
            return;
          }
          const payload = JSON.stringify({
            metadata: { ideName: "antigravity" }
          });
          const req = https.request({
            hostname: "127.0.0.1",
            port,
            path: "/exa.language_server_pb.LanguageServerService/GetUserStatus",
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Connect-Protocol-Version": "1",
              "X-Codeium-Csrf-Token": token
            },
            rejectUnauthorized: false,
            timeout: 5e3
          }, (res) => {
            if (res.statusCode !== 200) {
              res.resume();
              resolve(null);
              return;
            }
            let body = "";
            res.on("data", (chunk) => {
              body += chunk;
              if (body.length > 1024 * 1024) {
                res.destroy();
                resolve(null);
              }
            });
            res.on("end", () => {
              try {
                resolve(JSON.parse(body));
              } catch {
                resolve(null);
              }
            });
            res.on("error", () => resolve(null));
          });
          req.on("error", () => resolve(null));
          req.on("timeout", () => {
            req.destroy();
            resolve(null);
          });
          req.write(payload);
          req.end();
        });
      }
      /** Parse API response into simple model array */
      _parseModels(raw) {
        if (!this._resetTimeCache) {
          this._resetTimeCache = /* @__PURE__ */ new Map();
        }
        const configs = raw?.userStatus?.cascadeModelConfigData?.clientModelConfigs;
        if (!Array.isArray(configs))
          return [];
        const models = [];
        for (const cfg of configs) {
          if (!cfg || typeof cfg.label !== "string" || !cfg.label.trim())
            continue;
          const label = cfg.label.trim().substring(0, 128);
          let remaining = 0;
          let resetTime = null;
          if (cfg.quotaInfo) {
            const frac = cfg.quotaInfo.remainingFraction;
            if (typeof frac === "number" && Number.isFinite(frac)) {
              remaining = Math.max(0, Math.min(1, frac));
            }
            if (typeof cfg.quotaInfo.resetTime === "string") {
              resetTime = cfg.quotaInfo.resetTime;
              this._resetTimeCache.set(label, resetTime);
            }
          }
          if (!resetTime && this._resetTimeCache.has(label)) {
            const cachedTime = this._resetTimeCache.get(label);
            if (new Date(cachedTime).getTime() > Date.now()) {
              resetTime = cachedTime;
            } else {
              this._resetTimeCache.delete(label);
            }
          }
          models.push({
            label: this._formatLabel(label),
            remaining,
            // 0.0 ~ 1.0
            resetTime
            // ISO string or null
          });
        }
        return this._groupModels(models).sort((a, b) => a.remaining - b.remaining);
      }
      /**
       * Group models by provider.
       * - "Claude" group: Claude Sonnet, Claude Opus, GPT OSS
       * - "Gemini" group: Gemini Pro, Gemini Flash
       * Ungrouped models remain as-is.
       */
      _groupModels(models) {
        const GROUP_RULES = [
          {
            name: "Claude",
            test: (label) => /claude/i.test(label) || /gpt\s*oss/i.test(label)
          },
          {
            name: "Gemini",
            test: (label) => /gemini/i.test(label)
          }
        ];
        const groups = /* @__PURE__ */ new Map();
        const ungrouped = [];
        for (const m of models) {
          const rule = GROUP_RULES.find((r) => r.test(m.label));
          if (rule) {
            if (!groups.has(rule.name)) {
              groups.set(rule.name, { remaining: m.remaining, resetTime: m.resetTime, members: [] });
            }
            const g = groups.get(rule.name);
            g.remaining = Math.min(g.remaining, m.remaining);
            if (m.resetTime) {
              if (!g.resetTime || new Date(m.resetTime) < new Date(g.resetTime)) {
                g.resetTime = m.resetTime;
              }
            }
            g.members.push(m.label);
          } else {
            ungrouped.push(m);
          }
        }
        const result = [];
        for (const [name, g] of groups) {
          result.push({
            label: name,
            remaining: g.remaining,
            resetTime: g.resetTime,
            isGroup: true,
            members: g.members
          });
        }
        return [...result, ...ungrouped];
      }
      /** Clean up model label */
      _formatLabel(label) {
        return label.replace(/[_-]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).trim();
      }
    };
    module2.exports = { TelemetryService };
  }
});

// src/telegram/scanWorkflows.js
var require_scanWorkflows = __commonJS({
  "src/telegram/scanWorkflows.js"(exports2, module2) {
    "use strict";
    var fs2 = require("fs");
    var path2 = require("path");
    var os2 = require("os");
    var {
      t
    } = require_i18n();
    function _scanDir(dirPath) {
      const commands = [];
      try {
        if (!fs2.existsSync(dirPath))
          return commands;
        const files = fs2.readdirSync(dirPath).filter((f) => f.endsWith(".md"));
        for (const file of files) {
          const name = file.replace(/\.md$/, "");
          if (name === "write-prd")
            continue;
          const cmdName = name.replace(/-/g, "_").replace(/[^a-z0-9_]/gi, "").toLowerCase().substring(0, 32);
          if (!cmdName)
            continue;
          let description = t("wf.default_desc", { name });
          try {
            const content = fs2.readFileSync(path2.join(dirPath, file), "utf-8");
            const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
            if (fmMatch) {
              const descMatch = fmMatch[1].match(/description:\s*(.+)/i);
              if (descMatch) {
                description = descMatch[1].trim().substring(0, 256);
              }
            }
          } catch (_) {
          }
          commands.push({ command: cmdName, description, originalName: name });
        }
      } catch (_) {
      }
      return commands;
    }
    function scanWorkflows(workspaceRoot) {
      const workflowMap = /* @__PURE__ */ new Map();
      if (workspaceRoot) {
        const wsDir = path2.join(workspaceRoot, ".agent", "workflows");
        for (const cmd of _scanDir(wsDir)) {
          workflowMap.set(cmd.command, cmd);
        }
      }
      const globalDir = path2.join(os2.homedir(), ".agent", "workflows");
      for (const cmd of _scanDir(globalDir)) {
        if (!workflowMap.has(cmd.command)) {
          workflowMap.set(cmd.command, cmd);
        }
      }
      return Array.from(workflowMap.values());
    }
    module2.exports = { scanWorkflows };
  }
});

// src/telegram/TelegramService.js
var require_TelegramService = __commonJS({
  "src/telegram/TelegramService.js"(exports2, module2) {
    "use strict";
    var https = require("https");
    var fs2 = require("fs");
    var { scanWorkflows } = require_scanWorkflows();
    var { t } = require_i18n();
    var TelegramService = class {
      constructor(log2) {
        this._log = log2 || (() => {
        });
        this._botToken = null;
        this._chatId = null;
        this._polling = false;
        this._pollTimer = null;
        this._offset = 0;
        this.onMessageReceived = null;
        this.onStatusRequest = null;
        this.onStopRequest = null;
        this.onHelpRequest = null;
        this.onStartRequest = null;
        this.onAutoAcceptRequest = null;
        this.onConfigRequest = null;
        this.onQueueRequest = null;
        this.onWorkflowRequest = null;
        this.onMediaReceived = null;
        this.onTaskRequest = null;
        this.onPrdRequest = null;
        this.onChatRequest = null;
        this.onModelRequest = null;
        this.onSummaryRequest = null;
        this.detailedNotification = false;
      }
      /** @returns {string|null} Current bot token */
      get botToken() {
        return this._botToken;
      }
      /** @returns {string|null} Current chat ID */
      get chatId() {
        return this._chatId;
      }
      /** @returns {boolean} Whether the service is actively polling */
      isConnected() {
        return this._polling;
      }
      /**
       * Start the Telegram bot service with the given token and chat ID.
       * Begins long polling and sends a connection message.
       * @param {string} botToken
       * @param {string} chatId
       * @param {string} [workspaceRoot] - Workspace root path for scanning workflow files
       */
      async start(botToken, chatId, workspaceRoot) {
        this._botToken = botToken;
        this._chatId = chatId;
        this._workspaceRoot = workspaceRoot;
        this._polling = true;
        await this.setMyCommands(workspaceRoot);
        await this.sendMessage(t("tg.connected"));
        this._poll();
        this._log("[Telegram] \uBD07 \uC11C\uBE44\uC2A4 \uC2DC\uC791\uB428");
      }
      /** Stop polling and clear timers. */
      stop() {
        this._polling = false;
        if (this._pollTimer) {
          clearTimeout(this._pollTimer);
          this._pollTimer = null;
        }
        this._log("[Telegram] \uBD07 \uC11C\uBE44\uC2A4 \uC911\uC9C0\uB428");
      }
      /** Dispose — stop and clean up. */
      dispose() {
        this.stop();
      }
      /**
       * Send a text message to the configured chat.
       * Splits into chunks if text exceeds 4096 characters.
       * Never throws — errors are logged silently.
       */
      async sendMessage(text) {
        try {
          if (!this._botToken || !this._chatId)
            return;
          const maxLen = 4096;
          for (let i = 0; i < text.length; i += maxLen) {
            const chunk = text.substring(i, i + maxLen);
            try {
              await this._telegramApiCall("sendMessage", {
                chat_id: this._chatId,
                text: chunk,
                parse_mode: "Markdown"
              });
            } catch (markdownErr) {
              try {
                await this._telegramApiCall("sendMessage", {
                  chat_id: this._chatId,
                  text: chunk
                });
              } catch (plainErr) {
                this._log("[Telegram] sendMessage error: " + plainErr.message);
              }
            }
          }
        } catch (err) {
          this._log("[Telegram] sendMessage error: " + err.message);
        }
      }
      /**
       * Send a photo file to the configured chat via Telegram sendPhoto API.
       * Uses multipart/form-data to upload the local file.
       * Never throws — errors are logged silently.
       * @param {string} photoPath - Absolute path to the image file
       * @param {string} [caption] - Optional caption for the photo
       */
      async sendPhoto(photoPath, caption) {
        try {
          if (!this._botToken || !this._chatId)
            return;
          if (!fs2.existsSync(photoPath)) {
            this._log(`[Telegram] sendPhoto \uD30C\uC77C \uC5C6\uC74C: ${photoPath}`);
            return;
          }
          const path2 = require("path");
          const boundary = "----TelegramBotBoundary" + Date.now();
          const fileName = path2.basename(photoPath);
          const fileData = fs2.readFileSync(photoPath);
          const parts = [];
          parts.push(Buffer.from(
            `--${boundary}\r
Content-Disposition: form-data; name="chat_id"\r
\r
${this._chatId}\r
`
          ));
          if (caption) {
            parts.push(Buffer.from(
              `--${boundary}\r
Content-Disposition: form-data; name="caption"\r
\r
${caption}\r
`
            ));
          }
          parts.push(Buffer.from(
            `--${boundary}\r
Content-Disposition: form-data; name="photo"; filename="${fileName}"\r
Content-Type: application/octet-stream\r
\r
`
          ));
          parts.push(fileData);
          parts.push(Buffer.from(`\r
--${boundary}--\r
`));
          const body = Buffer.concat(parts);
          await new Promise((resolve, reject) => {
            const options = {
              hostname: "api.telegram.org",
              port: 443,
              path: `/bot${this._botToken}/sendPhoto`,
              method: "POST",
              headers: {
                "Content-Type": `multipart/form-data; boundary=${boundary}`,
                "Content-Length": body.length
              },
              timeout: 6e4
            };
            const req = https.request(options, (res) => {
              let data = "";
              res.on("data", (chunk) => {
                data += chunk;
              });
              res.on("end", () => {
                try {
                  const parsed = JSON.parse(data);
                  if (parsed.ok) {
                    resolve(parsed.result);
                  } else {
                    reject(new Error(`Telegram sendPhoto error: ${parsed.description || "Unknown"}`));
                  }
                } catch (e) {
                  reject(new Error(`JSON parse error: ${e.message}`));
                }
              });
            });
            req.on("error", (err) => reject(err));
            req.on("timeout", () => {
              req.destroy();
              reject(new Error("sendPhoto timeout"));
            });
            req.write(body);
            req.end();
          });
          this._log(`[Telegram] \u{1F4F7} \uC0AC\uC9C4 \uC804\uC1A1 \uC644\uB8CC: ${fileName}`);
        } catch (err) {
          this._log(`[Telegram] sendPhoto \uC624\uB958: ${err.message}`);
        }
      }
      /**
       * 개별 작업 완료 결과를 텔레그램으로 전송.
       * @param {string} taskText - 완료된 작업명
       * @param {number} iteration - 현재 반복 횟수
       * @param {{ completed: number, total: number }} progress - 진행률 (완료/전체)
       * @param {string[]} [imagePaths] - 작업 중 생성된 이미지 파일 경로 배열
       */
      async sendTaskResult(taskText, iteration, progress, imagePaths) {
        const { completed, total } = progress;
        const percent = total > 0 ? Math.round(completed / total * 100) : 0;
        const bar = "\u2588".repeat(Math.round(percent / 10)) + "\u2591".repeat(10 - Math.round(percent / 10));
        const message = [
          t("tg.task_completed"),
          ``,
          `${t("tg.task_label")} ${taskText}`,
          `${t("tg.iteration_label")} ${iteration}${t("tg.iteration_suffix")}`,
          `${t("tg.progress_label")} ${completed}/${total} (${percent}%)`,
          `[${bar}]`
        ].join("\n");
        await this.sendMessage(message);
        if (imagePaths && imagePaths.length > 0) {
          for (const imgPath of imagePaths) {
            const path2 = require("path");
            await this.sendPhoto(imgPath, `\u{1F5BC} ${path2.basename(imgPath)}`);
          }
        }
      }
      /**
       * 세션 완료 결과를 텔레그램으로 전송.
       * detailedNotification 플래그와 무관하게 항상 호출됨.
       * @param {string} sessionLabel - 세션 제목
       * @param {Array<{text: string, completed: boolean}>} tasks - 작업 목록
       * @param {number} totalIterations - 총 반복 횟수
       */
      async sendSessionResult(sessionLabel, tasks, totalIterations) {
        const taskLines = (tasks || []).map((t2) => {
          const icon = t2.completed ? "\u2705" : "\u274C";
          return `${icon} ${t2.text}`;
        });
        const message = [
          `${t("tg.session_completed")} ${sessionLabel || t("tg.unknown")}`,
          ``,
          t("tg.task_results"),
          ...taskLines,
          ``,
          `${t("tg.total_iterations")} ${totalIterations}${t("tg.total_iterations_suffix")}`
        ].join("\n");
        await this.sendMessage(message);
      }
      /**
       * Long-poll for incoming updates from Telegram.
       * Recursively calls itself via setTimeout.
       */
      async _poll() {
        if (!this._polling)
          return;
        try {
          const result = await this._telegramApiCall("getUpdates", {
            offset: this._offset,
            timeout: 30
          });
          if (result && Array.isArray(result)) {
            for (const update of result) {
              this._offset = update.update_id + 1;
              if (update.message) {
                this._handleMessage(update.message);
              }
            }
          }
        } catch (err) {
          this._log(`[Telegram] polling \uC624\uB958: ${err.message}`);
        }
        if (this._polling) {
          this._pollTimer = setTimeout(() => this._poll(), 1e3);
        }
      }
      /**
       * Handle an incoming message — dispatch commands or forward text.
       * Also handles media messages (photo / document) via onMediaReceived callback.
       */
      _handleMessage(message) {
        if (!message)
          return;
        const fromChat = message.chat ? message.chat.id : void 0;
        if (String(fromChat) !== String(this._chatId)) {
          this._log(`[Telegram] \u26A0 Ignored message from unauthorized chat: ${fromChat}`);
          return;
        }
        const mediaFiles = [];
        if (message.photo && Array.isArray(message.photo) && message.photo.length > 0) {
          const bestPhoto = message.photo[message.photo.length - 1];
          mediaFiles.push({
            fileId: bestPhoto.file_id,
            fileName: "photo.jpg",
            type: "photo"
          });
        }
        if (message.document) {
          mediaFiles.push({
            fileId: message.document.file_id,
            fileName: message.document.file_name || "document",
            type: "document"
          });
        }
        if (mediaFiles.length > 0) {
          const captionText = (message.caption || "").trim();
          if (this.onMediaReceived) {
            this.onMediaReceived(captionText, mediaFiles);
          }
          return;
        }
        if (!message.text)
          return;
        const text = message.text.trim();
        const cmdMatch = text.match(/^\/([a-zA-Z0-9_-]+)(?:@[a-zA-Z0-9_]+)?(?:\s+([\s\S]*))?$/);
        if (!cmdMatch) {
          if (text.startsWith("/")) {
            this.sendMessage(t("tg.unknown_command", { cmd: text.substring(1, 31) }));
          } else if (this.onChatRequest) {
            this.onChatRequest(text);
          }
          return;
        }
        const cmdName = cmdMatch[1];
        const cmd = cmdName.toLowerCase();
        const args = (cmdMatch[2] || "").trim();
        switch (cmd) {
          case "help":
          case "ayuda":
            if (this.onHelpRequest)
              this.onHelpRequest();
            return;
          case "status":
          case "quota":
          case "cuota":
            if (this.onStatusRequest)
              this.onStatusRequest();
            return;
          case "summary":
          case "resumen":
          case "acciones":
            if (this.onSummaryRequest)
              this.onSummaryRequest();
            return;
          case "model":
            if (this.onModelRequest)
              this.onModelRequest(args);
            return;
          case "start":
            if (this.onStartRequest)
              this.onStartRequest();
            return;
          case "stop":
            if (this.onStopRequest)
              this.onStopRequest();
            return;
          case "autoaccept":
            if (this.onAutoAcceptRequest)
              this.onAutoAcceptRequest();
            return;
          case "config":
            if (this.onConfigRequest)
              this.onConfigRequest();
            return;
          case "queue":
            if (this.onQueueRequest)
              this.onQueueRequest();
            return;
          case "prd":
            if (!args)
              this.sendMessage(t("tg.prd_usage"));
            else if (this.onPrdRequest)
              this.onPrdRequest(args);
            return;
          case "task":
            if (!args)
              this.sendMessage(t("tg.task_usage"));
            else if (this.onTaskRequest)
              this.onTaskRequest(args);
            return;
          default: {
            let workflow = null;
            try {
              workflow = scanWorkflows(this._workspaceRoot).find((w) => w.command.toLowerCase() === cmd || w.originalName.toLowerCase() === cmd) || null;
            } catch (e) {
            }
            if (workflow && this.onWorkflowRequest) {
              this.onWorkflowRequest(workflow.originalName, args);
            } else {
              this.sendMessage(t("tg.unknown_command", { cmd: cmdName }));
            }
          }
        }
      }
      /**
       * Make a POST request to the Telegram Bot API.
       * @param {string} method - API method name (e.g. 'sendMessage', 'getUpdates')
       * @param {object} body - JSON body to send
       * @returns {Promise<any>} Parsed JSON result
       */
      _telegramApiCall(method, body) {
        return new Promise((resolve, reject) => {
          const postData = JSON.stringify(body);
          const options = {
            hostname: "api.telegram.org",
            port: 443,
            path: `/bot${this._botToken}/${method}`,
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(postData)
            },
            timeout: 35e3
            // 35s timeout for long polling
          };
          const req = https.request(options, (res) => {
            let data = "";
            res.on("data", (chunk) => {
              data += chunk;
            });
            res.on("end", () => {
              try {
                const parsed = JSON.parse(data);
                if (parsed.ok) {
                  resolve(parsed.result);
                } else {
                  reject(new Error(`Telegram API error: ${parsed.description || "Unknown"}`));
                }
              } catch (e) {
                reject(new Error(`JSON parse error: ${e.message}`));
              }
            });
          });
          req.on("error", (err) => reject(err));
          req.on("timeout", () => {
            req.destroy();
            reject(new Error("Request timeout"));
          });
          req.write(postData);
          req.end();
        });
      }
      /**
       * Download a file from Telegram servers to a local path.
       * Uses getFile API to obtain file_path, then downloads the binary content.
       * @param {string} fileId - Telegram file_id
       * @param {string} destPath - Local destination path to save the file
       * @returns {Promise<{ success: boolean, path?: string, error?: string }>}
       */
      downloadFile(fileId, destPath) {
        return this._telegramApiCall("getFile", { file_id: fileId }).then((fileInfo) => {
          const filePath = fileInfo.file_path;
          const fileUrl = `/file/bot${this._botToken}/${filePath}`;
          return new Promise((resolve, reject) => {
            const options = {
              hostname: "api.telegram.org",
              port: 443,
              path: fileUrl,
              method: "GET",
              timeout: 6e4
              // 60s timeout for file download
            };
            const req = https.request(options, (res) => {
              if (res.statusCode !== 200) {
                reject(new Error(`HTTP ${res.statusCode} downloading file`));
                return;
              }
              const fileStream = fs2.createWriteStream(destPath);
              res.pipe(fileStream);
              fileStream.on("finish", () => {
                fileStream.close();
                resolve({ success: true, path: destPath });
              });
              fileStream.on("error", (err) => {
                try {
                  fs2.unlinkSync(destPath);
                } catch (_) {
                }
                reject(err);
              });
            });
            req.on("error", (err) => reject(err));
            req.on("timeout", () => {
              req.destroy();
              reject(new Error("File download timeout"));
            });
            req.end();
          });
        }).then((result) => {
          this._log(`[Telegram] \uD30C\uC77C \uB2E4\uC6B4\uB85C\uB4DC \uC644\uB8CC: ${destPath}`);
          return result;
        }).catch((err) => {
          this._log(`[Telegram] \uD30C\uC77C \uB2E4\uC6B4\uB85C\uB4DC \uC2E4\uD328: ${err.message}`);
          return { success: false, error: err.message };
        });
      }
      /**
       * Register slash commands with Telegram via setMyCommands API.
       * This enables the auto-complete menu when users type '/' in the chat.
       * Includes hardcoded commands + dynamically scanned workflow commands.
       * @param {string} [workspaceRoot] - Workspace root for scanning .agent/workflows/
       */
      async setMyCommands(workspaceRoot) {
        try {
          const builtInCommands = [
            { command: "help", description: t("tg.cmd_help") },
            { command: "status", description: t("tg.cmd_status") },
            { command: "quota", description: t("tg.cmd_quota") },
            { command: "start", description: t("tg.cmd_start") },
            { command: "stop", description: t("tg.cmd_stop") },
            { command: "autoaccept", description: t("tg.cmd_autoaccept") },
            { command: "config", description: t("tg.cmd_config") },
            { command: "queue", description: t("tg.cmd_queue") },
            { command: "task", description: t("tg.cmd_task") },
            { command: "prd", description: t("tg.cmd_prd") },
            { command: "model", description: t("tg.cmd_model") },
            { command: "summary", description: t("tg.cmd_summary") }
          ];
          const builtInNames = new Set(builtInCommands.map((c) => c.command));
          const dynamicCommands = scanWorkflows(workspaceRoot).filter((cmd) => !builtInNames.has(cmd.command)).map((cmd) => ({ command: cmd.command, description: cmd.description }));
          const allCommands = [...builtInCommands, ...dynamicCommands];
          await this._telegramApiCall("setMyCommands", {
            commands: allCommands
          });
          this._log(`[Telegram] setMyCommands \uB4F1\uB85D \uC644\uB8CC (${builtInCommands.length} \uAE30\uBCF8 + ${dynamicCommands.length} \uC6CC\uD06C\uD50C\uB85C\uC6B0)`);
        } catch (err) {
          this._log(`[Telegram] setMyCommands \uC2E4\uD328: ${err.message}`);
        }
      }
      /**
       * Ralph Loop log callback — only forwards important events to Telegram.
       * Filters by level ('error') or by presence of key emoji/markers in msg.
       */
      onRalphLog(logEntry) {
        if (!logEntry)
          return;
        const { msg, level } = logEntry;
        const importantMarkers = this.detailedNotification ? ["\u2550\u2550\u2550", t("tg.marker_task_completed"), t("tg.marker_all_tasks"), "\u274C", "\u{1F680}", "\u23F9", "\u{1F389}"] : ["\u{1F680}", "\u{1F389}", "\u274C"];
        const isImportant = level === "error" || importantMarkers.some((marker) => msg && msg.includes(marker));
        if (isImportant) {
          const prefix = level === "error" ? "\u{1F534} " : "";
          this.sendMessage(`${prefix}${msg}`);
        }
      }
    };
    module2.exports = { TelegramService };
  }
});

// src/telegram/loadCredentials.js
var require_loadCredentials = __commonJS({
  "src/telegram/loadCredentials.js"(exports2, module2) {
    "use strict";
    var fs2 = require("fs");
    var path2 = require("path");
    var os2 = require("os");
    function parseEnv(file) {
      if (!file || !fs2.existsSync(file))
        return null;
      const out = { botToken: "", chatId: "" };
      for (const line of fs2.readFileSync(file, "utf-8").split("\n")) {
        const trimmed = line.trim();
        if (trimmed.startsWith("TELEGRAM_BOT_TOKEN=")) {
          out.botToken = trimmed.substring("TELEGRAM_BOT_TOKEN=".length).trim();
        } else if (trimmed.startsWith("TELEGRAM_CHAT_ID=")) {
          out.chatId = trimmed.substring("TELEGRAM_CHAT_ID=".length).trim();
        }
      }
      return out;
    }
    function loadTelegramCredentials(workspaceRoot, homeDir = os2.homedir()) {
      const none = (reason) => ({ botToken: "", chatId: "", source: null, reason });
      const ws = parseEnv(workspaceRoot ? path2.join(workspaceRoot, ".env") : null);
      if (ws && (ws.botToken || ws.chatId)) {
        if (ws.botToken && ws.chatId)
          return { ...ws, source: "workspace" };
        return none("workspace .env has only one of TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID");
      }
      const g = parseEnv(path2.join(homeDir, ".telegram_antigravity.env"));
      if (g && g.botToken && g.chatId)
        return { ...g, source: "global" };
      if (g && (g.botToken || g.chatId))
        return none("~/.telegram_antigravity.env has only one of TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID");
      return none("no TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID found in workspace .env or ~/.telegram_antigravity.env");
    }
    module2.exports = { loadTelegramCredentials };
  }
});

// src/telegram/modelCommand.js
var require_modelCommand = __commonJS({
  "src/telegram/modelCommand.js"(exports2, module2) {
    "use strict";
    var { t } = require_i18n();
    var MODEL_ALIASES = {
      "sonnet": "sonnet",
      "claude sonnet": "sonnet",
      "opus": "opus",
      "claude opus": "opus",
      "pro": "gemini pro",
      "gemini": "gemini pro",
      "gemini pro": "gemini pro",
      "flash": "flash",
      "gemini flash": "flash",
      "gpt": "gpt"
    };
    function resolveModelAlias(input) {
      const key = (input || "").trim().toLowerCase().replace(/\s+/g, " ");
      return Object.prototype.hasOwnProperty.call(MODEL_ALIASES, key) ? MODEL_ALIASES[key] : null;
    }
    function createModelHandler({ ralphLoop, send, log: log2 }) {
      return async (arg) => {
        const wanted = (arg || "").trim();
        if (!wanted) {
          const current = await ralphLoop._getCurrentModel();
          await send(`${t("tg.model_current")} \`${current || t("tg.unknown")}\`

${t("tg.model_options")}`);
          return;
        }
        const keyword = resolveModelAlias(wanted);
        if (!keyword) {
          await send(t("tg.model_invalid", { name: wanted }));
          return;
        }
        if (ralphLoop.isBusy()) {
          await send(t("tg.model_busy"));
          return;
        }
        ralphLoop.setStandaloneRunning(true);
        try {
          await send(`${t("tg.model_switching")} *${keyword}*`);
          const clicked = await ralphLoop._switchModel(keyword);
          const current = clicked ? await ralphLoop._getCurrentModel() : null;
          const verified = !!current && keyword.split(" ").every((w) => current.toLowerCase().includes(w));
          if (verified) {
            await send(`${t("tg.model_switched")} \`${current}\``);
          } else {
            await send(`${t("tg.model_switch_failed")} \`${keyword}\` (${current || t("tg.unknown")})`);
          }
        } catch (e) {
          if (log2)
            log2("[Telegram] /model error: " + e.message);
          await send(`${t("tg.model_switch_failed")} \`${keyword}\` \u2014 ${e.message}`);
        } finally {
          ralphLoop.setStandaloneRunning(false);
        }
      };
    }
    module2.exports = { createModelHandler, resolveModelAlias, MODEL_ALIASES };
  }
});

// src/ralphTelegramIntegration.js
var require_ralphTelegramIntegration = __commonJS({
  "src/ralphTelegramIntegration.js"(exports2, module2) {
    "use strict";
    var vscode2 = require("vscode");
    var { RalphLoopManager, LoopState } = require_ralphLoop();
    var { RalphSidebarProvider } = require_RalphSidebarProvider();
    var { TelemetryService } = require_TelemetryService();
    var { TelegramService } = require_TelegramService();
    var { scanWorkflows } = require_scanWorkflows();
    var { loadTelegramCredentials } = require_loadCredentials();
    var { createModelHandler } = require_modelCommand();
    var ralphLoop = null;
    var sidebarProvider = null;
    var telemetryService = null;
    var telegramService = null;
    var statusBarRalph = null;
    function initRalphAndTelegram2(context, { log: log2, getAutoAcceptStatus, toggleAutoAccept }) {
      try {
        telemetryService = new TelemetryService({ context, log: log2 });
        ralphLoop = new RalphLoopManager({
          log: log2,
          cdpPort: vscode2.workspace.getConfiguration("autoAcceptFree").get("cdpPort", 9e3),
          onStateChange: () => updateRalphStatusBar()
        });
        statusBarRalph = vscode2.window.createStatusBarItem(vscode2.StatusBarAlignment.Right, 98);
        statusBarRalph.command = "autoAntigravity.startRalphLoop";
        context.subscriptions.push(statusBarRalph);
        updateRalphStatusBar();
        statusBarRalph.show();
        const autoAcceptAdapter = {
          get isEnabled() {
            return typeof getAutoAcceptStatus === "function" ? !!getAutoAcceptStatus() : false;
          },
          toggle: async () => {
            if (typeof toggleAutoAccept === "function") {
              await toggleAutoAccept();
            }
          }
        };
        sidebarProvider = new RalphSidebarProvider(
          context.extensionUri,
          ralphLoop,
          autoAcceptAdapter,
          log2,
          telemetryService
        );
        context.subscriptions.push(
          vscode2.window.registerWebviewViewProvider(
            RalphSidebarProvider.viewType,
            sidebarProvider,
            { webviewOptions: { retainContextWhenHidden: true } }
          )
        );
        context.subscriptions.push(
          vscode2.commands.registerCommand("autoAntigravity.startRalphLoop", async () => {
            if (!ralphLoop)
              return;
            if (ralphLoop.getState() === LoopState.RUNNING) {
              await ralphLoop.stop();
            } else {
              await ralphLoop.start();
            }
            updateRalphStatusBar();
          }),
          vscode2.commands.registerCommand("autoAntigravity.stopRalphLoop", async () => {
            if (!ralphLoop)
              return;
            await ralphLoop.stop();
            updateRalphStatusBar();
          }),
          vscode2.commands.registerCommand("autoAntigravity.selectTaskFile", async () => {
            if (!ralphLoop)
              return;
            const uris = await vscode2.window.showOpenDialog({
              canSelectMany: false,
              filters: { "Markdown / Text": ["md", "txt"] },
              title: "Select Task File for Ralph Loop"
            });
            if (uris && uris[0]) {
              ralphLoop.setTaskFile(uris[0].fsPath);
              if (sidebarProvider)
                sidebarProvider.updateState();
            }
          }),
          vscode2.commands.registerCommand("autoAntigravity.pushNow", async () => {
            if (!ralphLoop || !ralphLoop.gitManager)
              return;
            try {
              await ralphLoop.gitManager.pushCurrentBranch();
              vscode2.window.showInformationMessage("DJ Auto Accept: Pushed current branch.");
            } catch (err) {
              vscode2.window.showErrorMessage(`Push failed: ${err.message}`);
            }
          }),
          vscode2.commands.registerCommand("autoAntigravity.connectTelegram", async () => {
            await connectTelegram({ context, log: log2, autoAcceptAdapter });
          }),
          vscode2.commands.registerCommand("autoAntigravity.disconnectTelegram", async () => {
            if (telegramService) {
              telegramService.stop();
              telegramService = null;
              vscode2.window.showInformationMessage("DJ Auto Accept: Telegram disconnected.");
            }
          })
        );
        const creds = loadTelegramCredentials(context);
        if (creds && creds.botToken) {
          connectTelegram({ context, log: log2, autoAcceptAdapter, silent: true }).catch(() => {
          });
        }
      } catch (err) {
        if (log2)
          log2(`[Ralph/Telegram] Initialization warning: ${err.message}`);
      }
    }
    async function connectTelegram({ context, log: log2, autoAcceptAdapter, silent = false }) {
      const creds = loadTelegramCredentials(context);
      if (!creds || !creds.botToken) {
        if (!silent) {
          vscode2.window.showWarningMessage(
            "Telegram bot token not configured. Set autoAntigravity.telegram.botToken in settings."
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
        log: log2,
        onStatus: () => ({
          autoAccept: autoAcceptAdapter.isEnabled,
          ralphState: ralphLoop ? ralphLoop.getState() : "IDLE",
          iteration: ralphLoop ? ralphLoop.currentIteration : 0
        }),
        onToggleAutoAccept: async () => {
          await autoAcceptAdapter.toggle();
          return autoAcceptAdapter.isEnabled;
        },
        onModelCommand: createModelHandler({ log: log2 }),
        onScanWorkflows: () => scanWorkflows()
      });
      telegramService.start();
      if (!silent) {
        vscode2.window.showInformationMessage("DJ Auto Accept: Telegram connected.");
      }
    }
    function updateRalphStatusBar() {
      if (!statusBarRalph || !ralphLoop)
        return;
      const state = ralphLoop.getState();
      switch (state) {
        case LoopState.RUNNING:
          statusBarRalph.text = `$(sync~spin) Ralph: #${ralphLoop.currentIteration}`;
          statusBarRalph.backgroundColor = new vscode2.ThemeColor("statusBarItem.warningBackground");
          statusBarRalph.tooltip = "Ralph Loop is RUNNING \u2014 click to stop";
          break;
        case LoopState.STOPPING:
          statusBarRalph.text = "$(loading~spin) Ralph: Stopping...";
          statusBarRalph.backgroundColor = new vscode2.ThemeColor("statusBarItem.errorBackground");
          statusBarRalph.tooltip = "Ralph Loop is stopping...";
          break;
        case LoopState.QUOTA_PAUSED:
          statusBarRalph.text = "$(watch) Ralph: Quota Paused";
          statusBarRalph.backgroundColor = new vscode2.ThemeColor("statusBarItem.errorBackground");
          statusBarRalph.tooltip = "Ralph Loop paused \u2014 waiting for model quota reset";
          break;
        default:
          statusBarRalph.text = "$(debug-start) Ralph: IDLE";
          statusBarRalph.backgroundColor = void 0;
          statusBarRalph.tooltip = "Ralph Loop is IDLE \u2014 click to start";
          break;
      }
      if (sidebarProvider)
        sidebarProvider.updateState();
    }
    function disposeRalphAndTelegram2() {
      if (telegramService) {
        try {
          telegramService.stop();
        } catch (e) {
        }
        telegramService = null;
      }
      if (ralphLoop && typeof ralphLoop.stop === "function") {
        try {
          ralphLoop.stop();
        } catch (e) {
        }
      }
    }
    module2.exports = {
      initRalphAndTelegram: initRalphAndTelegram2,
      disposeRalphAndTelegram: disposeRalphAndTelegram2
    };
  }
});

// node_modules/ws/lib/constants.js
var require_constants = __commonJS({
  "node_modules/ws/lib/constants.js"(exports2, module2) {
    "use strict";
    var BINARY_TYPES = ["nodebuffer", "arraybuffer", "fragments"];
    var hasBlob = typeof Blob !== "undefined";
    if (hasBlob)
      BINARY_TYPES.push("blob");
    module2.exports = {
      BINARY_TYPES,
      CLOSE_TIMEOUT: 3e4,
      EMPTY_BUFFER: Buffer.alloc(0),
      GUID: "258EAFA5-E914-47DA-95CA-C5AB0DC85B11",
      hasBlob,
      kForOnEventAttribute: Symbol("kIsForOnEventAttribute"),
      kListener: Symbol("kListener"),
      kStatusCode: Symbol("status-code"),
      kWebSocket: Symbol("websocket"),
      NOOP: () => {
      }
    };
  }
});

// node_modules/ws/lib/buffer-util.js
var require_buffer_util = __commonJS({
  "node_modules/ws/lib/buffer-util.js"(exports2, module2) {
    "use strict";
    var { websocketMask, websocketUnmask } = require("http");
    var {
      types: { isAnyArrayBuffer }
    } = require("util");
    var { EMPTY_BUFFER } = require_constants();
    var FastBuffer = Buffer[Symbol.species];
    function concat(list, totalLength) {
      if (list.length === 0)
        return EMPTY_BUFFER;
      if (list.length === 1)
        return list[0];
      const target = Buffer.allocUnsafe(totalLength);
      let offset = 0;
      for (let i = 0; i < list.length; i++) {
        const buf = list[i];
        target.set(buf, offset);
        offset += buf.length;
      }
      if (offset < totalLength) {
        return new FastBuffer(target.buffer, target.byteOffset, offset);
      }
      return target;
    }
    function _mask(source, mask, output, offset, length) {
      for (let i = 0; i < length; i++) {
        output[offset + i] = source[i] ^ mask[i & 3];
      }
    }
    function _unmask(buffer, mask) {
      for (let i = 0; i < buffer.length; i++) {
        buffer[i] ^= mask[i & 3];
      }
    }
    function toArrayBuffer(buf) {
      if (buf.length === buf.buffer.byteLength) {
        return buf.buffer;
      }
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
    }
    function toBuffer(data) {
      toBuffer.readOnly = true;
      if (Buffer.isBuffer(data))
        return data;
      let buf;
      if (isAnyArrayBuffer(data)) {
        buf = new FastBuffer(data);
      } else if (ArrayBuffer.isView(data)) {
        buf = new FastBuffer(data.buffer, data.byteOffset, data.byteLength);
      } else {
        buf = Buffer.from(data);
        toBuffer.readOnly = false;
      }
      return buf;
    }
    module2.exports = {
      concat,
      mask: _mask,
      toArrayBuffer,
      toBuffer,
      unmask: _unmask
    };
    if (websocketMask) {
      module2.exports.mask = function(source, mask, output, offset, length) {
        if (length < 24)
          _mask(source, mask, output, offset, length);
        else
          websocketMask(source, mask, output, offset, length);
      };
      module2.exports.unmask = function(buffer, mask) {
        if (buffer.length < 24)
          _unmask(buffer, mask);
        else
          websocketUnmask(buffer, mask);
      };
    } else if (!process.env.WS_NO_BUFFER_UTIL) {
      try {
        const bufferUtil = require("bufferutil");
        module2.exports.mask = function(source, mask, output, offset, length) {
          if (length < 48)
            _mask(source, mask, output, offset, length);
          else
            bufferUtil.mask(source, mask, output, offset, length);
        };
        module2.exports.unmask = function(buffer, mask) {
          if (buffer.length < 32)
            _unmask(buffer, mask);
          else
            bufferUtil.unmask(buffer, mask);
        };
      } catch (e) {
      }
    }
  }
});

// node_modules/ws/lib/limiter.js
var require_limiter = __commonJS({
  "node_modules/ws/lib/limiter.js"(exports2, module2) {
    "use strict";
    var kDone = Symbol("kDone");
    var kRun = Symbol("kRun");
    var Limiter = class {
      /**
       * Creates a new `Limiter`.
       *
       * @param {Number} [concurrency=Infinity] The maximum number of jobs allowed
       *     to run concurrently
       */
      constructor(concurrency) {
        this[kDone] = () => {
          this.pending--;
          this[kRun]();
        };
        this.concurrency = concurrency || Infinity;
        this.jobs = [];
        this.pending = 0;
      }
      /**
       * Adds a job to the queue.
       *
       * @param {Function} job The job to run
       * @public
       */
      add(job) {
        this.jobs.push(job);
        this[kRun]();
      }
      /**
       * Removes a job from the queue and runs it if possible.
       *
       * @private
       */
      [kRun]() {
        if (this.pending === this.concurrency)
          return;
        if (this.jobs.length) {
          const job = this.jobs.shift();
          this.pending++;
          job(this[kDone]);
        }
      }
    };
    module2.exports = Limiter;
  }
});

// node_modules/ws/lib/permessage-deflate.js
var require_permessage_deflate = __commonJS({
  "node_modules/ws/lib/permessage-deflate.js"(exports2, module2) {
    "use strict";
    var zlib = require("zlib");
    var bufferUtil = require_buffer_util();
    var Limiter = require_limiter();
    var { kStatusCode } = require_constants();
    var FastBuffer = Buffer[Symbol.species];
    var TRAILER = Buffer.from([0, 0, 255, 255]);
    var kPerMessageDeflate = Symbol("permessage-deflate");
    var kTotalLength = Symbol("total-length");
    var kCallback = Symbol("callback");
    var kBuffers = Symbol("buffers");
    var kError = Symbol("error");
    var windowBitsRegex = /^(?:[89]|1[0-5])$/;
    var zlibLimiter;
    var PerMessageDeflate = class {
      /**
       * Creates a PerMessageDeflate instance.
       *
       * @param {Object} [options] Configuration options
       * @param {(Boolean|Number)} [options.clientMaxWindowBits] Advertise support
       *     for, or request, a custom client window size
       * @param {Boolean} [options.clientNoContextTakeover=false] Advertise/
       *     acknowledge disabling of client context takeover
       * @param {Number} [options.concurrencyLimit=10] The number of concurrent
       *     calls to zlib
       * @param {Boolean} [options.isServer=false] Create the instance in either
       *     server or client mode
       * @param {Number} [options.maxPayload=0] The maximum allowed message length
       * @param {(Boolean|Number)} [options.serverMaxWindowBits] Request/confirm the
       *     use of a custom server window size
       * @param {Boolean} [options.serverNoContextTakeover=false] Request/accept
       *     disabling of server context takeover
       * @param {Number} [options.threshold=1024] Size (in bytes) below which
       *     messages should not be compressed if context takeover is disabled
       * @param {Object} [options.zlibDeflateOptions] Options to pass to zlib on
       *     deflate
       * @param {Object} [options.zlibInflateOptions] Options to pass to zlib on
       *     inflate
       */
      constructor(options) {
        this._options = options || {};
        this._threshold = this._options.threshold !== void 0 ? this._options.threshold : 1024;
        this._maxPayload = this._options.maxPayload | 0;
        this._isServer = !!this._options.isServer;
        this._deflate = null;
        this._inflate = null;
        this.params = null;
        if (!zlibLimiter) {
          const concurrency = this._options.concurrencyLimit !== void 0 ? this._options.concurrencyLimit : 10;
          zlibLimiter = new Limiter(concurrency);
        }
      }
      /**
       * @type {String}
       */
      static get extensionName() {
        return "permessage-deflate";
      }
      /**
       * Create an extension negotiation offer.
       *
       * @return {Object} Extension parameters
       * @public
       */
      offer() {
        const params = {};
        if (this._options.serverNoContextTakeover) {
          params.server_no_context_takeover = true;
        }
        if (this._options.clientNoContextTakeover) {
          params.client_no_context_takeover = true;
        }
        if (this._options.serverMaxWindowBits) {
          params.server_max_window_bits = this._options.serverMaxWindowBits;
        }
        if (this._options.clientMaxWindowBits) {
          params.client_max_window_bits = this._options.clientMaxWindowBits;
        } else if (this._options.clientMaxWindowBits == null) {
          params.client_max_window_bits = true;
        }
        return params;
      }
      /**
       * Accept an extension negotiation offer/response.
       *
       * @param {Array} configurations The extension negotiation offers/response
       * @return {Object} Accepted configuration
       * @public
       */
      accept(configurations) {
        configurations = this.normalizeParams(configurations);
        this.params = this._isServer ? this.acceptAsServer(configurations) : this.acceptAsClient(configurations);
        return this.params;
      }
      /**
       * Releases all resources used by the extension.
       *
       * @public
       */
      cleanup() {
        if (this._inflate) {
          this._inflate.close();
          this._inflate = null;
        }
        if (this._deflate) {
          const callback = this._deflate[kCallback];
          this._deflate.close();
          this._deflate = null;
          if (callback) {
            callback(
              new Error(
                "The deflate stream was closed while data was being processed"
              )
            );
          }
        }
      }
      /**
       *  Accept an extension negotiation offer.
       *
       * @param {Array} offers The extension negotiation offers
       * @return {Object} Accepted configuration
       * @private
       */
      acceptAsServer(offers) {
        const opts = this._options;
        const accepted = offers.find((params) => {
          if (opts.serverNoContextTakeover === false && params.server_no_context_takeover || params.server_max_window_bits && (opts.serverMaxWindowBits === false || typeof opts.serverMaxWindowBits === "number" && opts.serverMaxWindowBits > params.server_max_window_bits) || typeof opts.clientMaxWindowBits === "number" && (typeof params.client_max_window_bits === "number" ? opts.clientMaxWindowBits > params.client_max_window_bits : !params.client_max_window_bits)) {
            return false;
          }
          return true;
        });
        if (!accepted) {
          throw new Error("None of the extension offers can be accepted");
        }
        if (opts.serverNoContextTakeover) {
          accepted.server_no_context_takeover = true;
        }
        if (opts.clientNoContextTakeover) {
          accepted.client_no_context_takeover = true;
        }
        if (typeof opts.serverMaxWindowBits === "number") {
          accepted.server_max_window_bits = opts.serverMaxWindowBits;
        }
        if (typeof opts.clientMaxWindowBits === "number") {
          accepted.client_max_window_bits = opts.clientMaxWindowBits;
        } else if (accepted.client_max_window_bits === true || opts.clientMaxWindowBits === false) {
          delete accepted.client_max_window_bits;
        }
        return accepted;
      }
      /**
       * Accept the extension negotiation response.
       *
       * @param {Array} response The extension negotiation response
       * @return {Object} Accepted configuration
       * @private
       */
      acceptAsClient(response) {
        const params = response[0];
        if (this._options.clientNoContextTakeover === false && params.client_no_context_takeover) {
          throw new Error('Unexpected parameter "client_no_context_takeover"');
        }
        if (!params.client_max_window_bits) {
          if (typeof this._options.clientMaxWindowBits === "number") {
            params.client_max_window_bits = this._options.clientMaxWindowBits;
          }
        } else if (this._options.clientMaxWindowBits === false || typeof this._options.clientMaxWindowBits === "number" && params.client_max_window_bits > this._options.clientMaxWindowBits) {
          throw new Error(
            'Unexpected or invalid parameter "client_max_window_bits"'
          );
        }
        return params;
      }
      /**
       * Normalize parameters.
       *
       * @param {Array} configurations The extension negotiation offers/response
       * @return {Array} The offers/response with normalized parameters
       * @private
       */
      normalizeParams(configurations) {
        configurations.forEach((params) => {
          Object.keys(params).forEach((key) => {
            let value = params[key];
            if (value.length > 1) {
              throw new Error(`Parameter "${key}" must have only a single value`);
            }
            value = value[0];
            if (key === "client_max_window_bits") {
              if (value !== true) {
                if (!windowBitsRegex.test(value)) {
                  throw new TypeError(
                    `Invalid value for parameter "${key}": ${value}`
                  );
                }
                value = +value;
              } else if (!this._isServer) {
                throw new TypeError(
                  `Invalid value for parameter "${key}": ${value}`
                );
              }
            } else if (key === "server_max_window_bits") {
              if (!windowBitsRegex.test(value)) {
                throw new TypeError(
                  `Invalid value for parameter "${key}": ${value}`
                );
              }
              value = +value;
            } else if (key === "client_no_context_takeover" || key === "server_no_context_takeover") {
              if (value !== true) {
                throw new TypeError(
                  `Invalid value for parameter "${key}": ${value}`
                );
              }
            } else {
              throw new Error(`Unknown parameter "${key}"`);
            }
            params[key] = value;
          });
        });
        return configurations;
      }
      /**
       * Decompress data. Concurrency limited.
       *
       * @param {Buffer} data Compressed data
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @public
       */
      decompress(data, fin, callback) {
        zlibLimiter.add((done) => {
          this._decompress(data, fin, (err, result) => {
            done();
            callback(err, result);
          });
        });
      }
      /**
       * Compress data. Concurrency limited.
       *
       * @param {(Buffer|String)} data Data to compress
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @public
       */
      compress(data, fin, callback) {
        zlibLimiter.add((done) => {
          this._compress(data, fin, (err, result) => {
            done();
            callback(err, result);
          });
        });
      }
      /**
       * Decompress data.
       *
       * @param {Buffer} data Compressed data
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @private
       */
      _decompress(data, fin, callback) {
        const endpoint = this._isServer ? "client" : "server";
        if (!this._inflate) {
          const key = `${endpoint}_max_window_bits`;
          const windowBits = typeof this.params[key] !== "number" ? zlib.Z_DEFAULT_WINDOWBITS : this.params[key];
          this._inflate = zlib.createInflateRaw({
            ...this._options.zlibInflateOptions,
            windowBits
          });
          this._inflate[kPerMessageDeflate] = this;
          this._inflate[kTotalLength] = 0;
          this._inflate[kBuffers] = [];
          this._inflate.on("error", inflateOnError);
          this._inflate.on("data", inflateOnData);
        }
        this._inflate[kCallback] = callback;
        this._inflate.write(data);
        if (fin)
          this._inflate.write(TRAILER);
        this._inflate.flush(() => {
          const err = this._inflate[kError];
          if (err) {
            this._inflate.close();
            this._inflate = null;
            callback(err);
            return;
          }
          const data2 = bufferUtil.concat(
            this._inflate[kBuffers],
            this._inflate[kTotalLength]
          );
          if (this._inflate._readableState.endEmitted) {
            this._inflate.close();
            this._inflate = null;
          } else {
            this._inflate[kTotalLength] = 0;
            this._inflate[kBuffers] = [];
            if (fin && this.params[`${endpoint}_no_context_takeover`]) {
              this._inflate.reset();
            }
          }
          callback(null, data2);
        });
      }
      /**
       * Compress data.
       *
       * @param {(Buffer|String)} data Data to compress
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @private
       */
      _compress(data, fin, callback) {
        const endpoint = this._isServer ? "server" : "client";
        if (!this._deflate) {
          const key = `${endpoint}_max_window_bits`;
          const windowBits = typeof this.params[key] !== "number" ? zlib.Z_DEFAULT_WINDOWBITS : this.params[key];
          this._deflate = zlib.createDeflateRaw({
            ...this._options.zlibDeflateOptions,
            windowBits
          });
          this._deflate[kTotalLength] = 0;
          this._deflate[kBuffers] = [];
          this._deflate.on("data", deflateOnData);
        }
        this._deflate[kCallback] = callback;
        this._deflate.write(data);
        this._deflate.flush(zlib.Z_SYNC_FLUSH, () => {
          if (!this._deflate) {
            return;
          }
          let data2 = bufferUtil.concat(
            this._deflate[kBuffers],
            this._deflate[kTotalLength]
          );
          if (fin) {
            data2 = new FastBuffer(data2.buffer, data2.byteOffset, data2.length - 4);
          }
          this._deflate[kCallback] = null;
          this._deflate[kTotalLength] = 0;
          this._deflate[kBuffers] = [];
          if (fin && this.params[`${endpoint}_no_context_takeover`]) {
            this._deflate.reset();
          }
          callback(null, data2);
        });
      }
    };
    module2.exports = PerMessageDeflate;
    function deflateOnData(chunk) {
      this[kBuffers].push(chunk);
      this[kTotalLength] += chunk.length;
    }
    function inflateOnData(chunk) {
      this[kTotalLength] += chunk.length;
      if (this[kPerMessageDeflate]._maxPayload < 1 || this[kTotalLength] <= this[kPerMessageDeflate]._maxPayload) {
        this[kBuffers].push(chunk);
        return;
      }
      this[kError] = new RangeError("Max payload size exceeded");
      this[kError].code = "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH";
      this[kError][kStatusCode] = 1009;
      this.removeListener("data", inflateOnData);
      this.reset();
    }
    function inflateOnError(err) {
      this[kPerMessageDeflate]._inflate = null;
      if (this[kError]) {
        this[kCallback](this[kError]);
        return;
      }
      err[kStatusCode] = 1007;
      this[kCallback](err);
    }
  }
});

// node_modules/ws/lib/validation.js
var require_validation = __commonJS({
  "node_modules/ws/lib/validation.js"(exports2, module2) {
    "use strict";
    var { isUtf8 } = require("buffer");
    var { hasBlob } = require_constants();
    var tokenChars = [
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      // 0 - 15
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      // 16 - 31
      0,
      1,
      0,
      1,
      1,
      1,
      1,
      1,
      0,
      0,
      1,
      1,
      0,
      1,
      1,
      0,
      // 32 - 47
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      0,
      0,
      0,
      0,
      0,
      0,
      // 48 - 63
      0,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      // 64 - 79
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      0,
      0,
      0,
      1,
      1,
      // 80 - 95
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      // 96 - 111
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      0,
      1,
      0,
      1,
      0
      // 112 - 127
    ];
    function isValidStatusCode(code) {
      return code >= 1e3 && code <= 1014 && code !== 1004 && code !== 1005 && code !== 1006 || code >= 3e3 && code <= 4999;
    }
    function _isValidUTF8(buf) {
      const len = buf.length;
      let i = 0;
      while (i < len) {
        if ((buf[i] & 128) === 0) {
          i++;
        } else if ((buf[i] & 224) === 192) {
          if (i + 1 === len || (buf[i + 1] & 192) !== 128 || (buf[i] & 254) === 192) {
            return false;
          }
          i += 2;
        } else if ((buf[i] & 240) === 224) {
          if (i + 2 >= len || (buf[i + 1] & 192) !== 128 || (buf[i + 2] & 192) !== 128 || buf[i] === 224 && (buf[i + 1] & 224) === 128 || // Overlong
          buf[i] === 237 && (buf[i + 1] & 224) === 160) {
            return false;
          }
          i += 3;
        } else if ((buf[i] & 248) === 240) {
          if (i + 3 >= len || (buf[i + 1] & 192) !== 128 || (buf[i + 2] & 192) !== 128 || (buf[i + 3] & 192) !== 128 || buf[i] === 240 && (buf[i + 1] & 240) === 128 || // Overlong
          buf[i] === 244 && buf[i + 1] > 143 || buf[i] > 244) {
            return false;
          }
          i += 4;
        } else {
          return false;
        }
      }
      return true;
    }
    function isBlob(value) {
      return hasBlob && typeof value === "object" && typeof value.arrayBuffer === "function" && typeof value.type === "string" && typeof value.stream === "function" && (value[Symbol.toStringTag] === "Blob" || value[Symbol.toStringTag] === "File");
    }
    module2.exports = {
      isBlob,
      isValidStatusCode,
      isValidUTF8: _isValidUTF8,
      tokenChars
    };
    if (isUtf8) {
      module2.exports.isValidUTF8 = function(buf) {
        return buf.length < 24 ? _isValidUTF8(buf) : isUtf8(buf);
      };
    } else if (!process.env.WS_NO_UTF_8_VALIDATE) {
      try {
        const isValidUTF8 = require("utf-8-validate");
        module2.exports.isValidUTF8 = function(buf) {
          return buf.length < 32 ? _isValidUTF8(buf) : isValidUTF8(buf);
        };
      } catch (e) {
      }
    }
  }
});

// node_modules/ws/lib/receiver.js
var require_receiver = __commonJS({
  "node_modules/ws/lib/receiver.js"(exports2, module2) {
    "use strict";
    var { Writable } = require("stream");
    var PerMessageDeflate = require_permessage_deflate();
    var {
      BINARY_TYPES,
      EMPTY_BUFFER,
      kStatusCode,
      kWebSocket
    } = require_constants();
    var { concat, toArrayBuffer, unmask } = require_buffer_util();
    var { isValidStatusCode, isValidUTF8 } = require_validation();
    var FastBuffer = Buffer[Symbol.species];
    var GET_INFO = 0;
    var GET_PAYLOAD_LENGTH_16 = 1;
    var GET_PAYLOAD_LENGTH_64 = 2;
    var GET_MASK = 3;
    var GET_DATA = 4;
    var INFLATING = 5;
    var DEFER_EVENT = 6;
    var Receiver = class extends Writable {
      /**
       * Creates a Receiver instance.
       *
       * @param {Object} [options] Options object
       * @param {Boolean} [options.allowSynchronousEvents=true] Specifies whether
       *     any of the `'message'`, `'ping'`, and `'pong'` events can be emitted
       *     multiple times in the same tick
       * @param {String} [options.binaryType=nodebuffer] The type for binary data
       * @param {Object} [options.extensions] An object containing the negotiated
       *     extensions
       * @param {Boolean} [options.isServer=false] Specifies whether to operate in
       *     client or server mode
       * @param {Number} [options.maxBufferedChunks=0] The maximum number of
       *     buffered data chunks
       * @param {Number} [options.maxFragments=0] The maximum number of message
       *     fragments
       * @param {Number} [options.maxPayload=0] The maximum allowed message length
       * @param {Boolean} [options.skipUTF8Validation=false] Specifies whether or
       *     not to skip UTF-8 validation for text and close messages
       */
      constructor(options = {}) {
        super();
        this._allowSynchronousEvents = options.allowSynchronousEvents !== void 0 ? options.allowSynchronousEvents : true;
        this._binaryType = options.binaryType || BINARY_TYPES[0];
        this._extensions = options.extensions || {};
        this._isServer = !!options.isServer;
        this._maxBufferedChunks = options.maxBufferedChunks | 0;
        this._maxFragments = options.maxFragments | 0;
        this._maxPayload = options.maxPayload | 0;
        this._skipUTF8Validation = !!options.skipUTF8Validation;
        this[kWebSocket] = void 0;
        this._bufferedBytes = 0;
        this._buffers = [];
        this._compressed = false;
        this._payloadLength = 0;
        this._mask = void 0;
        this._fragmented = 0;
        this._masked = false;
        this._fin = false;
        this._opcode = 0;
        this._totalPayloadLength = 0;
        this._messageLength = 0;
        this._numFragments = 0;
        this._fragments = [];
        this._errored = false;
        this._loop = false;
        this._state = GET_INFO;
      }
      /**
       * Implements `Writable.prototype._write()`.
       *
       * @param {Buffer} chunk The chunk of data to write
       * @param {String} encoding The character encoding of `chunk`
       * @param {Function} cb Callback
       * @private
       */
      _write(chunk, encoding, cb) {
        if (this._opcode === 8 && this._state == GET_INFO)
          return cb();
        if (this._maxBufferedChunks > 0 && this._buffers.length >= this._maxBufferedChunks) {
          cb(
            this.createError(
              RangeError,
              "Too many buffered chunks",
              false,
              1008,
              "WS_ERR_TOO_MANY_BUFFERED_PARTS"
            )
          );
          return;
        }
        this._bufferedBytes += chunk.length;
        this._buffers.push(chunk);
        this.startLoop(cb);
      }
      /**
       * Consumes `n` bytes from the buffered data.
       *
       * @param {Number} n The number of bytes to consume
       * @return {Buffer} The consumed bytes
       * @private
       */
      consume(n) {
        this._bufferedBytes -= n;
        if (n === this._buffers[0].length)
          return this._buffers.shift();
        if (n < this._buffers[0].length) {
          const buf = this._buffers[0];
          this._buffers[0] = new FastBuffer(
            buf.buffer,
            buf.byteOffset + n,
            buf.length - n
          );
          return new FastBuffer(buf.buffer, buf.byteOffset, n);
        }
        const dst = Buffer.allocUnsafe(n);
        do {
          const buf = this._buffers[0];
          const offset = dst.length - n;
          if (n >= buf.length) {
            dst.set(this._buffers.shift(), offset);
          } else {
            dst.set(new Uint8Array(buf.buffer, buf.byteOffset, n), offset);
            this._buffers[0] = new FastBuffer(
              buf.buffer,
              buf.byteOffset + n,
              buf.length - n
            );
          }
          n -= buf.length;
        } while (n > 0);
        return dst;
      }
      /**
       * Starts the parsing loop.
       *
       * @param {Function} cb Callback
       * @private
       */
      startLoop(cb) {
        this._loop = true;
        do {
          switch (this._state) {
            case GET_INFO:
              this.getInfo(cb);
              break;
            case GET_PAYLOAD_LENGTH_16:
              this.getPayloadLength16(cb);
              break;
            case GET_PAYLOAD_LENGTH_64:
              this.getPayloadLength64(cb);
              break;
            case GET_MASK:
              this.getMask();
              break;
            case GET_DATA:
              this.getData(cb);
              break;
            case INFLATING:
            case DEFER_EVENT:
              this._loop = false;
              return;
          }
        } while (this._loop);
        if (!this._errored)
          cb();
      }
      /**
       * Reads the first two bytes of a frame.
       *
       * @param {Function} cb Callback
       * @private
       */
      getInfo(cb) {
        if (this._bufferedBytes < 2) {
          this._loop = false;
          return;
        }
        let buf = this._buffers[0];
        if (buf.length > 2) {
          this._bufferedBytes -= 2;
          this._buffers[0] = new FastBuffer(
            buf.buffer,
            buf.byteOffset + 2,
            buf.length - 2
          );
        } else {
          buf = this.consume(2);
        }
        if ((buf[0] & 48) !== 0) {
          const error = this.createError(
            RangeError,
            "RSV2 and RSV3 must be clear",
            true,
            1002,
            "WS_ERR_UNEXPECTED_RSV_2_3"
          );
          cb(error);
          return;
        }
        const compressed = (buf[0] & 64) === 64;
        if (compressed && !this._extensions[PerMessageDeflate.extensionName]) {
          const error = this.createError(
            RangeError,
            "RSV1 must be clear",
            true,
            1002,
            "WS_ERR_UNEXPECTED_RSV_1"
          );
          cb(error);
          return;
        }
        this._fin = (buf[0] & 128) === 128;
        this._opcode = buf[0] & 15;
        this._payloadLength = buf[1] & 127;
        if (this._opcode === 0) {
          if (compressed) {
            const error = this.createError(
              RangeError,
              "RSV1 must be clear",
              true,
              1002,
              "WS_ERR_UNEXPECTED_RSV_1"
            );
            cb(error);
            return;
          }
          if (!this._fragmented) {
            const error = this.createError(
              RangeError,
              "invalid opcode 0",
              true,
              1002,
              "WS_ERR_INVALID_OPCODE"
            );
            cb(error);
            return;
          }
          this._opcode = this._fragmented;
        } else if (this._opcode === 1 || this._opcode === 2) {
          if (this._fragmented) {
            const error = this.createError(
              RangeError,
              `invalid opcode ${this._opcode}`,
              true,
              1002,
              "WS_ERR_INVALID_OPCODE"
            );
            cb(error);
            return;
          }
          this._compressed = compressed;
        } else if (this._opcode > 7 && this._opcode < 11) {
          if (!this._fin) {
            const error = this.createError(
              RangeError,
              "FIN must be set",
              true,
              1002,
              "WS_ERR_EXPECTED_FIN"
            );
            cb(error);
            return;
          }
          if (compressed) {
            const error = this.createError(
              RangeError,
              "RSV1 must be clear",
              true,
              1002,
              "WS_ERR_UNEXPECTED_RSV_1"
            );
            cb(error);
            return;
          }
          if (this._payloadLength > 125 || this._opcode === 8 && this._payloadLength === 1) {
            const error = this.createError(
              RangeError,
              `invalid payload length ${this._payloadLength}`,
              true,
              1002,
              "WS_ERR_INVALID_CONTROL_PAYLOAD_LENGTH"
            );
            cb(error);
            return;
          }
        } else {
          const error = this.createError(
            RangeError,
            `invalid opcode ${this._opcode}`,
            true,
            1002,
            "WS_ERR_INVALID_OPCODE"
          );
          cb(error);
          return;
        }
        if (!this._fin && !this._fragmented)
          this._fragmented = this._opcode;
        this._masked = (buf[1] & 128) === 128;
        if (this._isServer) {
          if (!this._masked) {
            const error = this.createError(
              RangeError,
              "MASK must be set",
              true,
              1002,
              "WS_ERR_EXPECTED_MASK"
            );
            cb(error);
            return;
          }
        } else if (this._masked) {
          const error = this.createError(
            RangeError,
            "MASK must be clear",
            true,
            1002,
            "WS_ERR_UNEXPECTED_MASK"
          );
          cb(error);
          return;
        }
        if (this._payloadLength === 126)
          this._state = GET_PAYLOAD_LENGTH_16;
        else if (this._payloadLength === 127)
          this._state = GET_PAYLOAD_LENGTH_64;
        else
          this.haveLength(cb);
      }
      /**
       * Gets extended payload length (7+16).
       *
       * @param {Function} cb Callback
       * @private
       */
      getPayloadLength16(cb) {
        if (this._bufferedBytes < 2) {
          this._loop = false;
          return;
        }
        this._payloadLength = this.consume(2).readUInt16BE(0);
        this.haveLength(cb);
      }
      /**
       * Gets extended payload length (7+64).
       *
       * @param {Function} cb Callback
       * @private
       */
      getPayloadLength64(cb) {
        if (this._bufferedBytes < 8) {
          this._loop = false;
          return;
        }
        const buf = this.consume(8);
        const num = buf.readUInt32BE(0);
        if (num > Math.pow(2, 53 - 32) - 1) {
          const error = this.createError(
            RangeError,
            "Unsupported WebSocket frame: payload length > 2^53 - 1",
            false,
            1009,
            "WS_ERR_UNSUPPORTED_DATA_PAYLOAD_LENGTH"
          );
          cb(error);
          return;
        }
        this._payloadLength = num * Math.pow(2, 32) + buf.readUInt32BE(4);
        this.haveLength(cb);
      }
      /**
       * Payload length has been read.
       *
       * @param {Function} cb Callback
       * @private
       */
      haveLength(cb) {
        if (this._payloadLength && this._opcode < 8) {
          this._totalPayloadLength += this._payloadLength;
          if (this._totalPayloadLength > this._maxPayload && this._maxPayload > 0) {
            const error = this.createError(
              RangeError,
              "Max payload size exceeded",
              false,
              1009,
              "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH"
            );
            cb(error);
            return;
          }
        }
        if (this._masked)
          this._state = GET_MASK;
        else
          this._state = GET_DATA;
      }
      /**
       * Reads mask bytes.
       *
       * @private
       */
      getMask() {
        if (this._bufferedBytes < 4) {
          this._loop = false;
          return;
        }
        this._mask = this.consume(4);
        this._state = GET_DATA;
      }
      /**
       * Reads data bytes.
       *
       * @param {Function} cb Callback
       * @private
       */
      getData(cb) {
        let data = EMPTY_BUFFER;
        if (this._payloadLength) {
          if (this._bufferedBytes < this._payloadLength) {
            this._loop = false;
            return;
          }
          data = this.consume(this._payloadLength);
          if (this._masked && (this._mask[0] | this._mask[1] | this._mask[2] | this._mask[3]) !== 0) {
            unmask(data, this._mask);
          }
        }
        this._mask = void 0;
        if (this._opcode > 7) {
          this.controlMessage(data, cb);
          return;
        }
        if (this._maxFragments > 0 && ++this._numFragments > this._maxFragments) {
          const error = this.createError(
            RangeError,
            "Too many message fragments",
            false,
            1008,
            "WS_ERR_TOO_MANY_BUFFERED_PARTS"
          );
          cb(error);
          return;
        }
        if (this._compressed) {
          this._state = INFLATING;
          this.decompress(data, cb);
          return;
        }
        if (data.length) {
          this._messageLength = this._totalPayloadLength;
          this._fragments.push(data);
        }
        this.dataMessage(cb);
      }
      /**
       * Decompresses data.
       *
       * @param {Buffer} data Compressed data
       * @param {Function} cb Callback
       * @private
       */
      decompress(data, cb) {
        const perMessageDeflate = this._extensions[PerMessageDeflate.extensionName];
        perMessageDeflate.decompress(data, this._fin, (err, buf) => {
          if (err)
            return cb(err);
          if (buf.length) {
            this._messageLength += buf.length;
            if (this._messageLength > this._maxPayload && this._maxPayload > 0) {
              const error = this.createError(
                RangeError,
                "Max payload size exceeded",
                false,
                1009,
                "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH"
              );
              cb(error);
              return;
            }
            this._fragments.push(buf);
          }
          this.dataMessage(cb);
          if (this._state === GET_INFO)
            this.startLoop(cb);
        });
      }
      /**
       * Handles a data message.
       *
       * @param {Function} cb Callback
       * @private
       */
      dataMessage(cb) {
        if (!this._fin) {
          this._state = GET_INFO;
          return;
        }
        const messageLength = this._messageLength;
        const fragments = this._fragments;
        this._totalPayloadLength = 0;
        this._messageLength = 0;
        this._fragmented = 0;
        this._numFragments = 0;
        this._fragments = [];
        if (this._opcode === 2) {
          let data;
          if (this._binaryType === "nodebuffer") {
            data = concat(fragments, messageLength);
          } else if (this._binaryType === "arraybuffer") {
            data = toArrayBuffer(concat(fragments, messageLength));
          } else if (this._binaryType === "blob") {
            data = new Blob(fragments);
          } else {
            data = fragments;
          }
          if (this._allowSynchronousEvents) {
            this.emit("message", data, true);
            this._state = GET_INFO;
          } else {
            this._state = DEFER_EVENT;
            setImmediate(() => {
              this.emit("message", data, true);
              this._state = GET_INFO;
              this.startLoop(cb);
            });
          }
        } else {
          const buf = concat(fragments, messageLength);
          if (!this._skipUTF8Validation && !isValidUTF8(buf)) {
            const error = this.createError(
              Error,
              "invalid UTF-8 sequence",
              true,
              1007,
              "WS_ERR_INVALID_UTF8"
            );
            cb(error);
            return;
          }
          if (this._state === INFLATING || this._allowSynchronousEvents) {
            this.emit("message", buf, false);
            this._state = GET_INFO;
          } else {
            this._state = DEFER_EVENT;
            setImmediate(() => {
              this.emit("message", buf, false);
              this._state = GET_INFO;
              this.startLoop(cb);
            });
          }
        }
      }
      /**
       * Handles a control message.
       *
       * @param {Buffer} data Data to handle
       * @return {(Error|RangeError|undefined)} A possible error
       * @private
       */
      controlMessage(data, cb) {
        if (this._opcode === 8) {
          if (data.length === 0) {
            this._loop = false;
            this.emit("conclude", 1005, EMPTY_BUFFER);
            this.end();
          } else {
            const code = data.readUInt16BE(0);
            if (!isValidStatusCode(code)) {
              const error = this.createError(
                RangeError,
                `invalid status code ${code}`,
                true,
                1002,
                "WS_ERR_INVALID_CLOSE_CODE"
              );
              cb(error);
              return;
            }
            const buf = new FastBuffer(
              data.buffer,
              data.byteOffset + 2,
              data.length - 2
            );
            if (!this._skipUTF8Validation && !isValidUTF8(buf)) {
              const error = this.createError(
                Error,
                "invalid UTF-8 sequence",
                true,
                1007,
                "WS_ERR_INVALID_UTF8"
              );
              cb(error);
              return;
            }
            this._loop = false;
            this.emit("conclude", code, buf);
            this.end();
          }
          this._state = GET_INFO;
          return;
        }
        if (this._allowSynchronousEvents) {
          this.emit(this._opcode === 9 ? "ping" : "pong", data);
          this._state = GET_INFO;
        } else {
          this._state = DEFER_EVENT;
          setImmediate(() => {
            this.emit(this._opcode === 9 ? "ping" : "pong", data);
            this._state = GET_INFO;
            this.startLoop(cb);
          });
        }
      }
      /**
       * Builds an error object.
       *
       * @param {function(new:Error|RangeError)} ErrorCtor The error constructor
       * @param {String} message The error message
       * @param {Boolean} prefix Specifies whether or not to add a default prefix to
       *     `message`
       * @param {Number} statusCode The status code
       * @param {String} errorCode The exposed error code
       * @return {(Error|RangeError)} The error
       * @private
       */
      createError(ErrorCtor, message, prefix, statusCode, errorCode) {
        this._loop = false;
        this._errored = true;
        const err = new ErrorCtor(
          prefix ? `Invalid WebSocket frame: ${message}` : message
        );
        Error.captureStackTrace(err, this.createError);
        err.code = errorCode;
        err[kStatusCode] = statusCode;
        return err;
      }
    };
    module2.exports = Receiver;
  }
});

// node_modules/ws/lib/sender.js
var require_sender = __commonJS({
  "node_modules/ws/lib/sender.js"(exports2, module2) {
    "use strict";
    var { Duplex } = require("stream");
    var { randomFillSync } = require("crypto");
    var {
      types: { isUint8Array }
    } = require("util");
    var PerMessageDeflate = require_permessage_deflate();
    var { EMPTY_BUFFER, kWebSocket, NOOP } = require_constants();
    var { isBlob, isValidStatusCode } = require_validation();
    var { mask: applyMask, toBuffer } = require_buffer_util();
    var kByteLength = Symbol("kByteLength");
    var maskBuffer = Buffer.alloc(4);
    var RANDOM_POOL_SIZE = 8 * 1024;
    var randomPool;
    var randomPoolPointer = RANDOM_POOL_SIZE;
    var DEFAULT = 0;
    var DEFLATING = 1;
    var GET_BLOB_DATA = 2;
    var Sender = class _Sender {
      /**
       * Creates a Sender instance.
       *
       * @param {Duplex} socket The connection socket
       * @param {Object} [extensions] An object containing the negotiated extensions
       * @param {Function} [generateMask] The function used to generate the masking
       *     key
       */
      constructor(socket, extensions, generateMask) {
        this._extensions = extensions || {};
        if (generateMask) {
          this._generateMask = generateMask;
          this._maskBuffer = Buffer.alloc(4);
        }
        this._socket = socket;
        this._firstFragment = true;
        this._compress = false;
        this._bufferedBytes = 0;
        this._queue = [];
        this._state = DEFAULT;
        this.onerror = NOOP;
        this[kWebSocket] = void 0;
      }
      /**
       * Frames a piece of data according to the HyBi WebSocket protocol.
       *
       * @param {(Buffer|String)} data The data to frame
       * @param {Object} options Options object
       * @param {Boolean} [options.fin=false] Specifies whether or not to set the
       *     FIN bit
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Buffer} [options.maskBuffer] The buffer used to store the masking
       *     key
       * @param {Number} options.opcode The opcode
       * @param {Boolean} [options.readOnly=false] Specifies whether `data` can be
       *     modified
       * @param {Boolean} [options.rsv1=false] Specifies whether or not to set the
       *     RSV1 bit
       * @return {(Buffer|String)[]} The framed data
       * @public
       */
      static frame(data, options) {
        let mask;
        let merge = false;
        let offset = 2;
        let skipMasking = false;
        if (options.mask) {
          mask = options.maskBuffer || maskBuffer;
          if (options.generateMask) {
            options.generateMask(mask);
          } else {
            if (randomPoolPointer === RANDOM_POOL_SIZE) {
              if (randomPool === void 0) {
                randomPool = Buffer.alloc(RANDOM_POOL_SIZE);
              }
              randomFillSync(randomPool, 0, RANDOM_POOL_SIZE);
              randomPoolPointer = 0;
            }
            mask[0] = randomPool[randomPoolPointer++];
            mask[1] = randomPool[randomPoolPointer++];
            mask[2] = randomPool[randomPoolPointer++];
            mask[3] = randomPool[randomPoolPointer++];
          }
          skipMasking = (mask[0] | mask[1] | mask[2] | mask[3]) === 0;
          offset = 6;
        }
        let dataLength;
        if (typeof data === "string") {
          if ((!options.mask || skipMasking) && options[kByteLength] !== void 0) {
            dataLength = options[kByteLength];
          } else {
            data = Buffer.from(data);
            dataLength = data.length;
          }
        } else {
          dataLength = data.length;
          merge = options.mask && options.readOnly && !skipMasking;
        }
        let payloadLength = dataLength;
        if (dataLength >= 65536) {
          offset += 8;
          payloadLength = 127;
        } else if (dataLength > 125) {
          offset += 2;
          payloadLength = 126;
        }
        const target = Buffer.allocUnsafe(merge ? dataLength + offset : offset);
        target[0] = options.fin ? options.opcode | 128 : options.opcode;
        if (options.rsv1)
          target[0] |= 64;
        target[1] = payloadLength;
        if (payloadLength === 126) {
          target.writeUInt16BE(dataLength, 2);
        } else if (payloadLength === 127) {
          target[2] = target[3] = 0;
          target.writeUIntBE(dataLength, 4, 6);
        }
        if (!options.mask) {
          return dataLength ? [target, data] : [target];
        }
        target[1] |= 128;
        target[offset - 4] = mask[0];
        target[offset - 3] = mask[1];
        target[offset - 2] = mask[2];
        target[offset - 1] = mask[3];
        if (!dataLength)
          return [target];
        if (skipMasking)
          return [target, data];
        if (merge) {
          applyMask(data, mask, target, offset, dataLength);
          return [target];
        }
        applyMask(data, mask, data, 0, dataLength);
        return [target, data];
      }
      /**
       * Sends a close message to the other peer.
       *
       * @param {Number} [code] The status code component of the body
       * @param {(String|Buffer)} [data] The message component of the body
       * @param {Boolean} [mask=false] Specifies whether or not to mask the message
       * @param {Function} [cb] Callback
       * @public
       */
      close(code, data, mask, cb) {
        let buf;
        if (code === void 0) {
          buf = EMPTY_BUFFER;
        } else if (typeof code !== "number" || !isValidStatusCode(code)) {
          throw new TypeError("First argument must be a valid error code number");
        } else if (data === void 0 || !data.length) {
          buf = Buffer.allocUnsafe(2);
          buf.writeUInt16BE(code, 0);
        } else {
          const length = Buffer.byteLength(data);
          if (length > 123) {
            throw new RangeError("The message must not be greater than 123 bytes");
          }
          buf = Buffer.allocUnsafe(2 + length);
          buf.writeUInt16BE(code, 0);
          if (typeof data === "string") {
            buf.write(data, 2);
          } else if (isUint8Array(data)) {
            buf.set(data, 2);
          } else {
            throw new TypeError("Second argument must be a string or a Uint8Array");
          }
        }
        const options = {
          [kByteLength]: buf.length,
          fin: true,
          generateMask: this._generateMask,
          mask,
          maskBuffer: this._maskBuffer,
          opcode: 8,
          readOnly: false,
          rsv1: false
        };
        if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, buf, false, options, cb]);
        } else {
          this.sendFrame(_Sender.frame(buf, options), cb);
        }
      }
      /**
       * Sends a ping message to the other peer.
       *
       * @param {*} data The message to send
       * @param {Boolean} [mask=false] Specifies whether or not to mask `data`
       * @param {Function} [cb] Callback
       * @public
       */
      ping(data, mask, cb) {
        let byteLength;
        let readOnly;
        if (typeof data === "string") {
          byteLength = Buffer.byteLength(data);
          readOnly = false;
        } else if (isBlob(data)) {
          byteLength = data.size;
          readOnly = false;
        } else {
          data = toBuffer(data);
          byteLength = data.length;
          readOnly = toBuffer.readOnly;
        }
        if (byteLength > 125) {
          throw new RangeError("The data size must not be greater than 125 bytes");
        }
        const options = {
          [kByteLength]: byteLength,
          fin: true,
          generateMask: this._generateMask,
          mask,
          maskBuffer: this._maskBuffer,
          opcode: 9,
          readOnly,
          rsv1: false
        };
        if (isBlob(data)) {
          if (this._state !== DEFAULT) {
            this.enqueue([this.getBlobData, data, false, options, cb]);
          } else {
            this.getBlobData(data, false, options, cb);
          }
        } else if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, data, false, options, cb]);
        } else {
          this.sendFrame(_Sender.frame(data, options), cb);
        }
      }
      /**
       * Sends a pong message to the other peer.
       *
       * @param {*} data The message to send
       * @param {Boolean} [mask=false] Specifies whether or not to mask `data`
       * @param {Function} [cb] Callback
       * @public
       */
      pong(data, mask, cb) {
        let byteLength;
        let readOnly;
        if (typeof data === "string") {
          byteLength = Buffer.byteLength(data);
          readOnly = false;
        } else if (isBlob(data)) {
          byteLength = data.size;
          readOnly = false;
        } else {
          data = toBuffer(data);
          byteLength = data.length;
          readOnly = toBuffer.readOnly;
        }
        if (byteLength > 125) {
          throw new RangeError("The data size must not be greater than 125 bytes");
        }
        const options = {
          [kByteLength]: byteLength,
          fin: true,
          generateMask: this._generateMask,
          mask,
          maskBuffer: this._maskBuffer,
          opcode: 10,
          readOnly,
          rsv1: false
        };
        if (isBlob(data)) {
          if (this._state !== DEFAULT) {
            this.enqueue([this.getBlobData, data, false, options, cb]);
          } else {
            this.getBlobData(data, false, options, cb);
          }
        } else if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, data, false, options, cb]);
        } else {
          this.sendFrame(_Sender.frame(data, options), cb);
        }
      }
      /**
       * Sends a data message to the other peer.
       *
       * @param {*} data The message to send
       * @param {Object} options Options object
       * @param {Boolean} [options.binary=false] Specifies whether `data` is binary
       *     or text
       * @param {Boolean} [options.compress=false] Specifies whether or not to
       *     compress `data`
       * @param {Boolean} [options.fin=false] Specifies whether the fragment is the
       *     last one
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Function} [cb] Callback
       * @public
       */
      send(data, options, cb) {
        const perMessageDeflate = this._extensions[PerMessageDeflate.extensionName];
        let opcode = options.binary ? 2 : 1;
        let rsv1 = options.compress;
        let byteLength;
        let readOnly;
        if (typeof data === "string") {
          byteLength = Buffer.byteLength(data);
          readOnly = false;
        } else if (isBlob(data)) {
          byteLength = data.size;
          readOnly = false;
        } else {
          data = toBuffer(data);
          byteLength = data.length;
          readOnly = toBuffer.readOnly;
        }
        if (this._firstFragment) {
          this._firstFragment = false;
          if (rsv1 && perMessageDeflate && perMessageDeflate.params[perMessageDeflate._isServer ? "server_no_context_takeover" : "client_no_context_takeover"]) {
            rsv1 = byteLength >= perMessageDeflate._threshold;
          }
          this._compress = rsv1;
        } else {
          rsv1 = false;
          opcode = 0;
        }
        if (options.fin)
          this._firstFragment = true;
        const opts = {
          [kByteLength]: byteLength,
          fin: options.fin,
          generateMask: this._generateMask,
          mask: options.mask,
          maskBuffer: this._maskBuffer,
          opcode,
          readOnly,
          rsv1
        };
        if (isBlob(data)) {
          if (this._state !== DEFAULT) {
            this.enqueue([this.getBlobData, data, this._compress, opts, cb]);
          } else {
            this.getBlobData(data, this._compress, opts, cb);
          }
        } else if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, data, this._compress, opts, cb]);
        } else {
          this.dispatch(data, this._compress, opts, cb);
        }
      }
      /**
       * Gets the contents of a blob as binary data.
       *
       * @param {Blob} blob The blob
       * @param {Boolean} [compress=false] Specifies whether or not to compress
       *     the data
       * @param {Object} options Options object
       * @param {Boolean} [options.fin=false] Specifies whether or not to set the
       *     FIN bit
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Buffer} [options.maskBuffer] The buffer used to store the masking
       *     key
       * @param {Number} options.opcode The opcode
       * @param {Boolean} [options.readOnly=false] Specifies whether `data` can be
       *     modified
       * @param {Boolean} [options.rsv1=false] Specifies whether or not to set the
       *     RSV1 bit
       * @param {Function} [cb] Callback
       * @private
       */
      getBlobData(blob, compress, options, cb) {
        this._bufferedBytes += options[kByteLength];
        this._state = GET_BLOB_DATA;
        blob.arrayBuffer().then((arrayBuffer) => {
          if (this._socket.destroyed) {
            const err = new Error(
              "The socket was closed while the blob was being read"
            );
            process.nextTick(callCallbacks, this, err, cb);
            return;
          }
          this._bufferedBytes -= options[kByteLength];
          const data = toBuffer(arrayBuffer);
          if (!compress) {
            this._state = DEFAULT;
            this.sendFrame(_Sender.frame(data, options), cb);
            this.dequeue();
          } else {
            this.dispatch(data, compress, options, cb);
          }
        }).catch((err) => {
          process.nextTick(onError, this, err, cb);
        });
      }
      /**
       * Dispatches a message.
       *
       * @param {(Buffer|String)} data The message to send
       * @param {Boolean} [compress=false] Specifies whether or not to compress
       *     `data`
       * @param {Object} options Options object
       * @param {Boolean} [options.fin=false] Specifies whether or not to set the
       *     FIN bit
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Buffer} [options.maskBuffer] The buffer used to store the masking
       *     key
       * @param {Number} options.opcode The opcode
       * @param {Boolean} [options.readOnly=false] Specifies whether `data` can be
       *     modified
       * @param {Boolean} [options.rsv1=false] Specifies whether or not to set the
       *     RSV1 bit
       * @param {Function} [cb] Callback
       * @private
       */
      dispatch(data, compress, options, cb) {
        if (!compress) {
          this.sendFrame(_Sender.frame(data, options), cb);
          return;
        }
        const perMessageDeflate = this._extensions[PerMessageDeflate.extensionName];
        this._bufferedBytes += options[kByteLength];
        this._state = DEFLATING;
        perMessageDeflate.compress(data, options.fin, (_, buf) => {
          if (this._socket.destroyed) {
            const err = new Error(
              "The socket was closed while data was being compressed"
            );
            callCallbacks(this, err, cb);
            return;
          }
          this._bufferedBytes -= options[kByteLength];
          this._state = DEFAULT;
          options.readOnly = false;
          this.sendFrame(_Sender.frame(buf, options), cb);
          this.dequeue();
        });
      }
      /**
       * Executes queued send operations.
       *
       * @private
       */
      dequeue() {
        while (this._state === DEFAULT && this._queue.length) {
          const params = this._queue.shift();
          this._bufferedBytes -= params[3][kByteLength];
          Reflect.apply(params[0], this, params.slice(1));
        }
      }
      /**
       * Enqueues a send operation.
       *
       * @param {Array} params Send operation parameters.
       * @private
       */
      enqueue(params) {
        this._bufferedBytes += params[3][kByteLength];
        this._queue.push(params);
      }
      /**
       * Sends a frame.
       *
       * @param {(Buffer | String)[]} list The frame to send
       * @param {Function} [cb] Callback
       * @private
       */
      sendFrame(list, cb) {
        if (list.length === 2) {
          this._socket.cork();
          this._socket.write(list[0]);
          this._socket.write(list[1], cb);
          this._socket.uncork();
        } else {
          this._socket.write(list[0], cb);
        }
      }
    };
    module2.exports = Sender;
    function callCallbacks(sender, err, cb) {
      if (typeof cb === "function")
        cb(err);
      for (let i = 0; i < sender._queue.length; i++) {
        const params = sender._queue[i];
        const callback = params[params.length - 1];
        if (typeof callback === "function")
          callback(err);
      }
    }
    function onError(sender, err, cb) {
      callCallbacks(sender, err, cb);
      sender.onerror(err);
    }
  }
});

// node_modules/ws/lib/event-target.js
var require_event_target = __commonJS({
  "node_modules/ws/lib/event-target.js"(exports2, module2) {
    "use strict";
    var { kForOnEventAttribute, kListener } = require_constants();
    var kCode = Symbol("kCode");
    var kData = Symbol("kData");
    var kError = Symbol("kError");
    var kMessage = Symbol("kMessage");
    var kReason = Symbol("kReason");
    var kTarget = Symbol("kTarget");
    var kType = Symbol("kType");
    var kWasClean = Symbol("kWasClean");
    var Event = class {
      /**
       * Create a new `Event`.
       *
       * @param {String} type The name of the event
       * @throws {TypeError} If the `type` argument is not specified
       */
      constructor(type) {
        this[kTarget] = null;
        this[kType] = type;
      }
      /**
       * @type {*}
       */
      get target() {
        return this[kTarget];
      }
      /**
       * @type {String}
       */
      get type() {
        return this[kType];
      }
    };
    Object.defineProperty(Event.prototype, "target", { enumerable: true });
    Object.defineProperty(Event.prototype, "type", { enumerable: true });
    var CloseEvent = class extends Event {
      /**
       * Create a new `CloseEvent`.
       *
       * @param {String} type The name of the event
       * @param {Object} [options] A dictionary object that allows for setting
       *     attributes via object members of the same name
       * @param {Number} [options.code=0] The status code explaining why the
       *     connection was closed
       * @param {String} [options.reason=''] A human-readable string explaining why
       *     the connection was closed
       * @param {Boolean} [options.wasClean=false] Indicates whether or not the
       *     connection was cleanly closed
       */
      constructor(type, options = {}) {
        super(type);
        this[kCode] = options.code === void 0 ? 0 : options.code;
        this[kReason] = options.reason === void 0 ? "" : options.reason;
        this[kWasClean] = options.wasClean === void 0 ? false : options.wasClean;
      }
      /**
       * @type {Number}
       */
      get code() {
        return this[kCode];
      }
      /**
       * @type {String}
       */
      get reason() {
        return this[kReason];
      }
      /**
       * @type {Boolean}
       */
      get wasClean() {
        return this[kWasClean];
      }
    };
    Object.defineProperty(CloseEvent.prototype, "code", { enumerable: true });
    Object.defineProperty(CloseEvent.prototype, "reason", { enumerable: true });
    Object.defineProperty(CloseEvent.prototype, "wasClean", { enumerable: true });
    var ErrorEvent = class extends Event {
      /**
       * Create a new `ErrorEvent`.
       *
       * @param {String} type The name of the event
       * @param {Object} [options] A dictionary object that allows for setting
       *     attributes via object members of the same name
       * @param {*} [options.error=null] The error that generated this event
       * @param {String} [options.message=''] The error message
       */
      constructor(type, options = {}) {
        super(type);
        this[kError] = options.error === void 0 ? null : options.error;
        this[kMessage] = options.message === void 0 ? "" : options.message;
      }
      /**
       * @type {*}
       */
      get error() {
        return this[kError];
      }
      /**
       * @type {String}
       */
      get message() {
        return this[kMessage];
      }
    };
    Object.defineProperty(ErrorEvent.prototype, "error", { enumerable: true });
    Object.defineProperty(ErrorEvent.prototype, "message", { enumerable: true });
    var MessageEvent = class extends Event {
      /**
       * Create a new `MessageEvent`.
       *
       * @param {String} type The name of the event
       * @param {Object} [options] A dictionary object that allows for setting
       *     attributes via object members of the same name
       * @param {*} [options.data=null] The message content
       */
      constructor(type, options = {}) {
        super(type);
        this[kData] = options.data === void 0 ? null : options.data;
      }
      /**
       * @type {*}
       */
      get data() {
        return this[kData];
      }
    };
    Object.defineProperty(MessageEvent.prototype, "data", { enumerable: true });
    var EventTarget = {
      /**
       * Register an event listener.
       *
       * @param {String} type A string representing the event type to listen for
       * @param {(Function|Object)} handler The listener to add
       * @param {Object} [options] An options object specifies characteristics about
       *     the event listener
       * @param {Boolean} [options.once=false] A `Boolean` indicating that the
       *     listener should be invoked at most once after being added. If `true`,
       *     the listener would be automatically removed when invoked.
       * @public
       */
      addEventListener(type, handler, options = {}) {
        for (const listener of this.listeners(type)) {
          if (!options[kForOnEventAttribute] && listener[kListener] === handler && !listener[kForOnEventAttribute]) {
            return;
          }
        }
        let wrapper;
        if (type === "message") {
          wrapper = function onMessage(data, isBinary) {
            const event = new MessageEvent("message", {
              data: isBinary ? data : data.toString()
            });
            event[kTarget] = this;
            callListener(handler, this, event);
          };
        } else if (type === "close") {
          wrapper = function onClose(code, message) {
            const event = new CloseEvent("close", {
              code,
              reason: message.toString(),
              wasClean: this._closeFrameReceived && this._closeFrameSent
            });
            event[kTarget] = this;
            callListener(handler, this, event);
          };
        } else if (type === "error") {
          wrapper = function onError(error) {
            const event = new ErrorEvent("error", {
              error,
              message: error.message
            });
            event[kTarget] = this;
            callListener(handler, this, event);
          };
        } else if (type === "open") {
          wrapper = function onOpen() {
            const event = new Event("open");
            event[kTarget] = this;
            callListener(handler, this, event);
          };
        } else {
          return;
        }
        wrapper[kForOnEventAttribute] = !!options[kForOnEventAttribute];
        wrapper[kListener] = handler;
        if (options.once) {
          this.once(type, wrapper);
        } else {
          this.on(type, wrapper);
        }
      },
      /**
       * Remove an event listener.
       *
       * @param {String} type A string representing the event type to remove
       * @param {(Function|Object)} handler The listener to remove
       * @public
       */
      removeEventListener(type, handler) {
        for (const listener of this.listeners(type)) {
          if (listener[kListener] === handler && !listener[kForOnEventAttribute]) {
            this.removeListener(type, listener);
            break;
          }
        }
      }
    };
    module2.exports = {
      CloseEvent,
      ErrorEvent,
      Event,
      EventTarget,
      MessageEvent
    };
    function callListener(listener, thisArg, event) {
      if (typeof listener === "object" && listener.handleEvent) {
        listener.handleEvent.call(listener, event);
      } else {
        listener.call(thisArg, event);
      }
    }
  }
});

// node_modules/ws/lib/extension.js
var require_extension = __commonJS({
  "node_modules/ws/lib/extension.js"(exports2, module2) {
    "use strict";
    var { tokenChars } = require_validation();
    function push(dest, name, elem) {
      if (dest[name] === void 0)
        dest[name] = [elem];
      else
        dest[name].push(elem);
    }
    function parse(header) {
      const offers = /* @__PURE__ */ Object.create(null);
      let params = /* @__PURE__ */ Object.create(null);
      let mustUnescape = false;
      let isEscaping = false;
      let inQuotes = false;
      let extensionName;
      let paramName;
      let start = -1;
      let code = -1;
      let end = -1;
      let i = 0;
      for (; i < header.length; i++) {
        code = header.charCodeAt(i);
        if (extensionName === void 0) {
          if (end === -1 && tokenChars[code] === 1) {
            if (start === -1)
              start = i;
          } else if (i !== 0 && (code === 32 || code === 9)) {
            if (end === -1 && start !== -1)
              end = i;
          } else if (code === 59 || code === 44) {
            if (start === -1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (end === -1)
              end = i;
            const name = header.slice(start, end);
            if (code === 44) {
              push(offers, name, params);
              params = /* @__PURE__ */ Object.create(null);
            } else {
              extensionName = name;
            }
            start = end = -1;
          } else {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
        } else if (paramName === void 0) {
          if (end === -1 && tokenChars[code] === 1) {
            if (start === -1)
              start = i;
          } else if (code === 32 || code === 9) {
            if (end === -1 && start !== -1)
              end = i;
          } else if (code === 59 || code === 44) {
            if (start === -1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (end === -1)
              end = i;
            push(params, header.slice(start, end), true);
            if (code === 44) {
              push(offers, extensionName, params);
              params = /* @__PURE__ */ Object.create(null);
              extensionName = void 0;
            }
            start = end = -1;
          } else if (code === 61 && start !== -1 && end === -1) {
            paramName = header.slice(start, i);
            start = end = -1;
          } else {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
        } else {
          if (isEscaping) {
            if (tokenChars[code] !== 1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (start === -1)
              start = i;
            else if (!mustUnescape)
              mustUnescape = true;
            isEscaping = false;
          } else if (inQuotes) {
            if (tokenChars[code] === 1) {
              if (start === -1)
                start = i;
            } else if (code === 34 && start !== -1) {
              inQuotes = false;
              end = i;
            } else if (code === 92) {
              isEscaping = true;
            } else {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
          } else if (code === 34 && header.charCodeAt(i - 1) === 61) {
            inQuotes = true;
          } else if (end === -1 && tokenChars[code] === 1) {
            if (start === -1)
              start = i;
          } else if (start !== -1 && (code === 32 || code === 9)) {
            if (end === -1)
              end = i;
          } else if (code === 59 || code === 44) {
            if (start === -1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (end === -1)
              end = i;
            let value = header.slice(start, end);
            if (mustUnescape) {
              value = value.replace(/\\/g, "");
              mustUnescape = false;
            }
            push(params, paramName, value);
            if (code === 44) {
              push(offers, extensionName, params);
              params = /* @__PURE__ */ Object.create(null);
              extensionName = void 0;
            }
            paramName = void 0;
            start = end = -1;
          } else {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
        }
      }
      if (start === -1 || inQuotes || code === 32 || code === 9) {
        throw new SyntaxError("Unexpected end of input");
      }
      if (end === -1)
        end = i;
      const token = header.slice(start, end);
      if (extensionName === void 0) {
        push(offers, token, params);
      } else {
        if (paramName === void 0) {
          push(params, token, true);
        } else if (mustUnescape) {
          push(params, paramName, token.replace(/\\/g, ""));
        } else {
          push(params, paramName, token);
        }
        push(offers, extensionName, params);
      }
      return offers;
    }
    function format(extensions) {
      return Object.keys(extensions).map((extension) => {
        let configurations = extensions[extension];
        if (!Array.isArray(configurations))
          configurations = [configurations];
        return configurations.map((params) => {
          return [extension].concat(
            Object.keys(params).map((k) => {
              let values = params[k];
              if (!Array.isArray(values))
                values = [values];
              return values.map((v) => v === true ? k : `${k}=${v}`).join("; ");
            })
          ).join("; ");
        }).join(", ");
      }).join(", ");
    }
    module2.exports = { format, parse };
  }
});

// node_modules/ws/lib/websocket.js
var require_websocket = __commonJS({
  "node_modules/ws/lib/websocket.js"(exports2, module2) {
    "use strict";
    var EventEmitter = require("events");
    var https = require("https");
    var http2 = require("http");
    var net = require("net");
    var querystring = require("querystring");
    var tls = require("tls");
    var { randomBytes, createHash } = require("crypto");
    var { Duplex, Readable } = require("stream");
    var { URL: URL2 } = require("url");
    var PerMessageDeflate = require_permessage_deflate();
    var Receiver = require_receiver();
    var Sender = require_sender();
    var { isBlob } = require_validation();
    var {
      BINARY_TYPES,
      CLOSE_TIMEOUT,
      EMPTY_BUFFER,
      GUID,
      kForOnEventAttribute,
      kListener,
      kStatusCode,
      kWebSocket,
      NOOP
    } = require_constants();
    var {
      EventTarget: { addEventListener, removeEventListener }
    } = require_event_target();
    var { format, parse } = require_extension();
    var { toBuffer } = require_buffer_util();
    var kAborted = Symbol("kAborted");
    var protocolVersions = [8, 13];
    var readyStates = ["CONNECTING", "OPEN", "CLOSING", "CLOSED"];
    var subprotocolRegex = /^[!#$%&'*+\-.0-9A-Z^_`|a-z~]+$/;
    var WebSocket = class _WebSocket extends EventEmitter {
      /**
       * Create a new `WebSocket`.
       *
       * @param {(String|URL)} address The URL to which to connect
       * @param {(String|String[])} [protocols] The subprotocols
       * @param {Object} [options] Connection options
       */
      constructor(address, protocols, options) {
        super();
        this._binaryType = BINARY_TYPES[0];
        this._closeCode = 1006;
        this._closeFrameReceived = false;
        this._closeFrameSent = false;
        this._closeMessage = EMPTY_BUFFER;
        this._closeTimer = null;
        this._errorEmitted = false;
        this._extensions = {};
        this._paused = false;
        this._protocol = "";
        this._readyState = _WebSocket.CONNECTING;
        this._receiver = null;
        this._sender = null;
        this._socket = null;
        if (address !== null) {
          this._bufferedAmount = 0;
          this._isServer = false;
          this._redirects = 0;
          if (protocols === void 0) {
            if (!options || options.protocols === void 0) {
              protocols = [];
            } else if (Array.isArray(options.protocols)) {
              protocols = options.protocols;
            } else {
              protocols = [options.protocols];
            }
          } else if (!Array.isArray(protocols)) {
            if (typeof protocols === "object" && protocols !== null) {
              options = protocols;
              if (options.protocols === void 0) {
                protocols = [];
              } else if (Array.isArray(options.protocols)) {
                protocols = options.protocols;
              } else {
                protocols = [options.protocols];
              }
            } else {
              protocols = [protocols];
            }
          }
          options = initAsClient(this, address, protocols, options);
        } else {
          this._isServer = true;
        }
        if (options.autoPong) {
          this._autoPong = true;
          this._autoPongComplete = () => autoPongComplete(this);
          this._pendingAutoPongs = 0;
          this._maxPendingAutoPongs = options.maxPendingAutoPongs | 0;
        }
        this._closeTimeout = options.closeTimeout;
      }
      /**
       * For historical reasons, the custom "nodebuffer" type is used by the default
       * instead of "blob".
       *
       * @type {String}
       */
      get binaryType() {
        return this._binaryType;
      }
      set binaryType(type) {
        if (!BINARY_TYPES.includes(type))
          return;
        this._binaryType = type;
        if (this._receiver)
          this._receiver._binaryType = type;
      }
      /**
       * @type {Number}
       */
      get bufferedAmount() {
        if (!this._socket)
          return this._bufferedAmount;
        return this._socket._writableState.length + this._sender._bufferedBytes;
      }
      /**
       * @type {String}
       */
      get extensions() {
        return Object.keys(this._extensions).join();
      }
      /**
       * @type {Boolean}
       */
      get isPaused() {
        return this._paused;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onclose() {
        return null;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onerror() {
        return null;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onopen() {
        return null;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onmessage() {
        return null;
      }
      /**
       * @type {String}
       */
      get protocol() {
        return this._protocol;
      }
      /**
       * @type {Number}
       */
      get readyState() {
        return this._readyState;
      }
      /**
       * @type {String}
       */
      get url() {
        return this._url;
      }
      /**
       * Set up the socket and the internal resources.
       *
       * @param {Duplex} socket The network socket between the server and client
       * @param {Buffer} head The first packet of the upgraded stream
       * @param {Object} options Options object
       * @param {Boolean} [options.allowSynchronousEvents=false] Specifies whether
       *     any of the `'message'`, `'ping'`, and `'pong'` events can be emitted
       *     multiple times in the same tick
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Number} [options.maxBufferedChunks=0] The maximum number of
       *     buffered data chunks
       * @param {Number} [options.maxFragments=0] The maximum number of message
       *     fragments
       * @param {Number} [options.maxPayload=0] The maximum allowed message size
       * @param {Boolean} [options.skipUTF8Validation=false] Specifies whether or
       *     not to skip UTF-8 validation for text and close messages
       * @private
       */
      setSocket(socket, head, options) {
        const receiver = new Receiver({
          allowSynchronousEvents: options.allowSynchronousEvents,
          binaryType: this.binaryType,
          extensions: this._extensions,
          isServer: this._isServer,
          maxBufferedChunks: options.maxBufferedChunks,
          maxFragments: options.maxFragments,
          maxPayload: options.maxPayload,
          skipUTF8Validation: options.skipUTF8Validation
        });
        const sender = new Sender(socket, this._extensions, options.generateMask);
        this._receiver = receiver;
        this._sender = sender;
        this._socket = socket;
        receiver[kWebSocket] = this;
        sender[kWebSocket] = this;
        socket[kWebSocket] = this;
        receiver.on("conclude", receiverOnConclude);
        receiver.on("drain", receiverOnDrain);
        receiver.on("error", receiverOnError);
        receiver.on("message", receiverOnMessage);
        receiver.on("ping", receiverOnPing);
        receiver.on("pong", receiverOnPong);
        sender.onerror = senderOnError;
        if (socket.setTimeout)
          socket.setTimeout(0);
        if (socket.setNoDelay)
          socket.setNoDelay();
        if (head.length > 0)
          socket.unshift(head);
        socket.on("close", socketOnClose);
        socket.on("data", socketOnData);
        socket.on("end", socketOnEnd);
        socket.on("error", socketOnError);
        this._readyState = _WebSocket.OPEN;
        this.emit("open");
      }
      /**
       * Emit the `'close'` event.
       *
       * @private
       */
      emitClose() {
        if (!this._socket) {
          this._readyState = _WebSocket.CLOSED;
          this.emit("close", this._closeCode, this._closeMessage);
          return;
        }
        if (this._extensions[PerMessageDeflate.extensionName]) {
          this._extensions[PerMessageDeflate.extensionName].cleanup();
        }
        this._receiver.removeAllListeners();
        this._readyState = _WebSocket.CLOSED;
        this.emit("close", this._closeCode, this._closeMessage);
      }
      /**
       * Start a closing handshake.
       *
       *          +----------+   +-----------+   +----------+
       *     - - -|ws.close()|-->|close frame|-->|ws.close()|- - -
       *    |     +----------+   +-----------+   +----------+     |
       *          +----------+   +-----------+         |
       * CLOSING  |ws.close()|<--|close frame|<--+-----+       CLOSING
       *          +----------+   +-----------+   |
       *    |           |                        |   +---+        |
       *                +------------------------+-->|fin| - - - -
       *    |         +---+                      |   +---+
       *     - - - - -|fin|<---------------------+
       *              +---+
       *
       * @param {Number} [code] Status code explaining why the connection is closing
       * @param {(String|Buffer)} [data] The reason why the connection is
       *     closing
       * @public
       */
      close(code, data) {
        if (this.readyState === _WebSocket.CLOSED)
          return;
        if (this.readyState === _WebSocket.CONNECTING) {
          const msg = "WebSocket was closed before the connection was established";
          abortHandshake(this, this._req, msg);
          return;
        }
        if (this.readyState === _WebSocket.CLOSING) {
          if (this._closeFrameSent && (this._closeFrameReceived || this._receiver._writableState.errorEmitted)) {
            this._socket.end();
          }
          return;
        }
        this._sender.close(code, data, !this._isServer, (err) => {
          if (err)
            return;
          this._closeFrameSent = true;
          if (this._closeFrameReceived || this._receiver._writableState.errorEmitted) {
            this._socket.end();
          }
        });
        this._readyState = _WebSocket.CLOSING;
        setCloseTimer(this);
      }
      /**
       * Pause the socket.
       *
       * @public
       */
      pause() {
        if (this.readyState === _WebSocket.CONNECTING || this.readyState === _WebSocket.CLOSED) {
          return;
        }
        this._paused = true;
        this._socket.pause();
      }
      /**
       * Send a ping.
       *
       * @param {*} [data] The data to send
       * @param {Boolean} [mask] Indicates whether or not to mask `data`
       * @param {Function} [cb] Callback which is executed when the ping is sent
       * @public
       */
      ping(data, mask, cb) {
        if (this.readyState === _WebSocket.CONNECTING) {
          throw new Error("WebSocket is not open: readyState 0 (CONNECTING)");
        }
        if (typeof data === "function") {
          cb = data;
          data = mask = void 0;
        } else if (typeof mask === "function") {
          cb = mask;
          mask = void 0;
        }
        if (typeof data === "number")
          data = data.toString();
        if (this.readyState !== _WebSocket.OPEN) {
          sendAfterClose(this, data, cb);
          return;
        }
        if (mask === void 0)
          mask = !this._isServer;
        this._sender.ping(data || EMPTY_BUFFER, mask, cb);
      }
      /**
       * Send a pong.
       *
       * @param {*} [data] The data to send
       * @param {Boolean} [mask] Indicates whether or not to mask `data`
       * @param {Function} [cb] Callback which is executed when the pong is sent
       * @public
       */
      pong(data, mask, cb) {
        if (this.readyState === _WebSocket.CONNECTING) {
          throw new Error("WebSocket is not open: readyState 0 (CONNECTING)");
        }
        if (typeof data === "function") {
          cb = data;
          data = mask = void 0;
        } else if (typeof mask === "function") {
          cb = mask;
          mask = void 0;
        }
        if (typeof data === "number")
          data = data.toString();
        if (this.readyState !== _WebSocket.OPEN) {
          sendAfterClose(this, data, cb);
          return;
        }
        if (mask === void 0)
          mask = !this._isServer;
        this._sender.pong(data || EMPTY_BUFFER, mask, cb);
      }
      /**
       * Resume the socket.
       *
       * @public
       */
      resume() {
        if (this.readyState === _WebSocket.CONNECTING || this.readyState === _WebSocket.CLOSED) {
          return;
        }
        this._paused = false;
        if (!this._receiver._writableState.needDrain)
          this._socket.resume();
      }
      /**
       * Send a data message.
       *
       * @param {*} data The message to send
       * @param {Object} [options] Options object
       * @param {Boolean} [options.binary] Specifies whether `data` is binary or
       *     text
       * @param {Boolean} [options.compress] Specifies whether or not to compress
       *     `data`
       * @param {Boolean} [options.fin=true] Specifies whether the fragment is the
       *     last one
       * @param {Boolean} [options.mask] Specifies whether or not to mask `data`
       * @param {Function} [cb] Callback which is executed when data is written out
       * @public
       */
      send(data, options, cb) {
        if (this.readyState === _WebSocket.CONNECTING) {
          throw new Error("WebSocket is not open: readyState 0 (CONNECTING)");
        }
        if (typeof options === "function") {
          cb = options;
          options = {};
        }
        if (typeof data === "number")
          data = data.toString();
        if (this.readyState !== _WebSocket.OPEN) {
          sendAfterClose(this, data, cb);
          return;
        }
        const opts = {
          binary: typeof data !== "string",
          mask: !this._isServer,
          compress: true,
          fin: true,
          ...options
        };
        if (!this._extensions[PerMessageDeflate.extensionName]) {
          opts.compress = false;
        }
        this._sender.send(data || EMPTY_BUFFER, opts, cb);
      }
      /**
       * Forcibly close the connection.
       *
       * @public
       */
      terminate() {
        if (this.readyState === _WebSocket.CLOSED)
          return;
        if (this.readyState === _WebSocket.CONNECTING) {
          const msg = "WebSocket was closed before the connection was established";
          abortHandshake(this, this._req, msg);
          return;
        }
        if (this._socket) {
          this._readyState = _WebSocket.CLOSING;
          this._socket.destroy();
        }
      }
    };
    Object.defineProperty(WebSocket, "CONNECTING", {
      enumerable: true,
      value: readyStates.indexOf("CONNECTING")
    });
    Object.defineProperty(WebSocket.prototype, "CONNECTING", {
      enumerable: true,
      value: readyStates.indexOf("CONNECTING")
    });
    Object.defineProperty(WebSocket, "OPEN", {
      enumerable: true,
      value: readyStates.indexOf("OPEN")
    });
    Object.defineProperty(WebSocket.prototype, "OPEN", {
      enumerable: true,
      value: readyStates.indexOf("OPEN")
    });
    Object.defineProperty(WebSocket, "CLOSING", {
      enumerable: true,
      value: readyStates.indexOf("CLOSING")
    });
    Object.defineProperty(WebSocket.prototype, "CLOSING", {
      enumerable: true,
      value: readyStates.indexOf("CLOSING")
    });
    Object.defineProperty(WebSocket, "CLOSED", {
      enumerable: true,
      value: readyStates.indexOf("CLOSED")
    });
    Object.defineProperty(WebSocket.prototype, "CLOSED", {
      enumerable: true,
      value: readyStates.indexOf("CLOSED")
    });
    [
      "binaryType",
      "bufferedAmount",
      "extensions",
      "isPaused",
      "protocol",
      "readyState",
      "url"
    ].forEach((property) => {
      Object.defineProperty(WebSocket.prototype, property, { enumerable: true });
    });
    ["open", "error", "close", "message"].forEach((method) => {
      Object.defineProperty(WebSocket.prototype, `on${method}`, {
        enumerable: true,
        get() {
          for (const listener of this.listeners(method)) {
            if (listener[kForOnEventAttribute])
              return listener[kListener];
          }
          return null;
        },
        set(handler) {
          for (const listener of this.listeners(method)) {
            if (listener[kForOnEventAttribute]) {
              this.removeListener(method, listener);
              break;
            }
          }
          if (typeof handler !== "function")
            return;
          this.addEventListener(method, handler, {
            [kForOnEventAttribute]: true
          });
        }
      });
    });
    WebSocket.prototype.addEventListener = addEventListener;
    WebSocket.prototype.removeEventListener = removeEventListener;
    module2.exports = WebSocket;
    function initAsClient(websocket, address, protocols, options) {
      const opts = {
        allowSynchronousEvents: true,
        autoPong: true,
        closeTimeout: CLOSE_TIMEOUT,
        protocolVersion: protocolVersions[1],
        maxBufferedChunks: 256 * 1024,
        maxFragments: 16 * 1024,
        maxPayload: 100 * 1024 * 1024,
        maxPendingAutoPongs: 60,
        skipUTF8Validation: false,
        perMessageDeflate: true,
        followRedirects: false,
        maxRedirects: 10,
        ...options,
        socketPath: void 0,
        hostname: void 0,
        protocol: void 0,
        protocols: void 0,
        timeout: void 0,
        method: "GET",
        host: void 0,
        path: void 0,
        port: void 0
      };
      if (!protocolVersions.includes(opts.protocolVersion)) {
        throw new RangeError(
          `Unsupported protocol version: ${opts.protocolVersion} (supported versions: ${protocolVersions.join(", ")})`
        );
      }
      let parsedUrl;
      if (address instanceof URL2) {
        parsedUrl = address;
      } else {
        try {
          parsedUrl = new URL2(address);
        } catch {
          throw new SyntaxError(`Invalid URL: ${address}`);
        }
      }
      if (parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:") {
        parsedUrl = new URL2(parsedUrl);
        parsedUrl.protocol = parsedUrl.protocol === "http:" ? "ws:" : "wss:";
      }
      websocket._url = parsedUrl.href;
      const isSecure = parsedUrl.protocol === "wss:";
      const isIpcUrl = parsedUrl.protocol === "ws+unix:";
      let invalidUrlMessage;
      if (parsedUrl.protocol !== "ws:" && !isSecure && !isIpcUrl) {
        invalidUrlMessage = `The URL's protocol must be one of "ws:", "wss:", "http:", "https:", or "ws+unix:"`;
      } else if (isIpcUrl && !parsedUrl.pathname) {
        invalidUrlMessage = "The URL's pathname is empty";
      } else if (parsedUrl.hash) {
        invalidUrlMessage = "The URL contains a fragment identifier";
      }
      if (invalidUrlMessage) {
        const err = new SyntaxError(invalidUrlMessage);
        if (websocket._redirects === 0) {
          throw err;
        } else {
          emitErrorAndClose(websocket, err);
          return;
        }
      }
      const defaultPort = isSecure ? 443 : 80;
      const key = randomBytes(16).toString("base64");
      const request = isSecure ? https.request : http2.request;
      const protocolSet = /* @__PURE__ */ new Set();
      let perMessageDeflate;
      opts.createConnection = opts.createConnection || (isSecure ? tlsConnect : netConnect);
      opts.defaultPort = opts.defaultPort || defaultPort;
      opts.port = parsedUrl.port || defaultPort;
      opts.host = parsedUrl.hostname.startsWith("[") ? parsedUrl.hostname.slice(1, -1) : parsedUrl.hostname;
      opts.headers = {
        ...opts.headers,
        "Sec-WebSocket-Version": opts.protocolVersion,
        "Sec-WebSocket-Key": key,
        Connection: "Upgrade",
        Upgrade: "websocket"
      };
      opts.path = parsedUrl.pathname + parsedUrl.search;
      opts.timeout = opts.handshakeTimeout;
      if (opts.perMessageDeflate) {
        perMessageDeflate = new PerMessageDeflate({
          ...opts.perMessageDeflate,
          isServer: false,
          maxPayload: opts.maxPayload
        });
        opts.headers["Sec-WebSocket-Extensions"] = format({
          [PerMessageDeflate.extensionName]: perMessageDeflate.offer()
        });
      }
      if (protocols.length) {
        for (const protocol of protocols) {
          if (typeof protocol !== "string" || !subprotocolRegex.test(protocol) || protocolSet.has(protocol)) {
            throw new SyntaxError(
              "An invalid or duplicated subprotocol was specified"
            );
          }
          protocolSet.add(protocol);
        }
        opts.headers["Sec-WebSocket-Protocol"] = protocols.join(",");
      }
      if (opts.origin) {
        if (opts.protocolVersion < 13) {
          opts.headers["Sec-WebSocket-Origin"] = opts.origin;
        } else {
          opts.headers.Origin = opts.origin;
        }
      }
      if (parsedUrl.username || parsedUrl.password) {
        const username = querystring.unescape(parsedUrl.username);
        const password = querystring.unescape(parsedUrl.password);
        opts.auth = `${username}:${password}`;
      }
      if (isIpcUrl) {
        const i = opts.path.indexOf(":");
        if (i === -1) {
          opts.socketPath = opts.path;
          opts.path = "";
        } else {
          opts.socketPath = opts.path.slice(0, i);
          opts.path = opts.path.slice(i + 1);
        }
      }
      let req;
      if (opts.followRedirects) {
        if (websocket._redirects === 0) {
          websocket._originalIpc = isIpcUrl;
          websocket._originalSecure = isSecure;
          websocket._originalHostOrSocketPath = isIpcUrl ? opts.socketPath : parsedUrl.host;
          const headers = options && options.headers;
          options = { ...options, headers: {} };
          if (headers) {
            for (const [key2, value] of Object.entries(headers)) {
              options.headers[key2.toLowerCase()] = value;
            }
          }
        } else if (websocket.listenerCount("redirect") === 0) {
          const isSameHost = isIpcUrl ? websocket._originalIpc ? opts.socketPath === websocket._originalHostOrSocketPath : false : websocket._originalIpc ? false : parsedUrl.host === websocket._originalHostOrSocketPath;
          if (!isSameHost || websocket._originalSecure && !isSecure) {
            delete opts.headers.authorization;
            delete opts.headers.cookie;
            if (!isSameHost)
              delete opts.headers.host;
            opts.auth = void 0;
          }
        }
        if (opts.auth && !options.headers.authorization) {
          options.headers.authorization = "Basic " + Buffer.from(opts.auth).toString("base64");
        }
        try {
          req = websocket._req = request(opts);
        } catch (err) {
          if (websocket._redirects === 0)
            throw err;
          emitErrorAndClose(websocket, err);
          return;
        }
        if (websocket._redirects) {
          websocket.emit("redirect", websocket.url, req);
        }
      } else {
        req = websocket._req = request(opts);
      }
      if (opts.timeout) {
        req.on("timeout", () => {
          abortHandshake(websocket, req, "Opening handshake has timed out");
        });
      }
      req.on("error", (err) => {
        if (req === null || req[kAborted])
          return;
        req = websocket._req = null;
        emitErrorAndClose(websocket, err);
      });
      req.on("response", (res) => {
        const location = res.headers.location;
        const statusCode = res.statusCode;
        if (location && opts.followRedirects && statusCode >= 300 && statusCode < 400) {
          if (++websocket._redirects > opts.maxRedirects) {
            abortHandshake(websocket, req, "Maximum redirects exceeded");
            return;
          }
          req.abort();
          let addr;
          try {
            addr = new URL2(location, address);
          } catch (e) {
            const err = new SyntaxError(`Invalid URL: ${location}`);
            emitErrorAndClose(websocket, err);
            return;
          }
          initAsClient(websocket, addr, protocols, options);
        } else if (!websocket.emit("unexpected-response", req, res)) {
          abortHandshake(
            websocket,
            req,
            `Unexpected server response: ${res.statusCode}`
          );
        }
      });
      req.on("upgrade", (res, socket, head) => {
        websocket.emit("upgrade", res);
        if (websocket.readyState !== WebSocket.CONNECTING)
          return;
        req = websocket._req = null;
        const upgrade = res.headers.upgrade;
        if (upgrade === void 0 || upgrade.toLowerCase() !== "websocket") {
          abortHandshake(websocket, socket, "Invalid Upgrade header");
          return;
        }
        const digest = createHash("sha1").update(key + GUID).digest("base64");
        if (res.headers["sec-websocket-accept"] !== digest) {
          abortHandshake(websocket, socket, "Invalid Sec-WebSocket-Accept header");
          return;
        }
        const serverProt = res.headers["sec-websocket-protocol"];
        let protError;
        if (serverProt !== void 0) {
          if (!protocolSet.size) {
            protError = "Server sent a subprotocol but none was requested";
          } else if (!protocolSet.has(serverProt)) {
            protError = "Server sent an invalid subprotocol";
          }
        } else if (protocolSet.size) {
          protError = "Server sent no subprotocol";
        }
        if (protError) {
          abortHandshake(websocket, socket, protError);
          return;
        }
        if (serverProt)
          websocket._protocol = serverProt;
        const secWebSocketExtensions = res.headers["sec-websocket-extensions"];
        if (secWebSocketExtensions !== void 0) {
          if (!perMessageDeflate) {
            const message = "Server sent a Sec-WebSocket-Extensions header but no extension was requested";
            abortHandshake(websocket, socket, message);
            return;
          }
          let extensions;
          try {
            extensions = parse(secWebSocketExtensions);
          } catch (err) {
            const message = "Invalid Sec-WebSocket-Extensions header";
            abortHandshake(websocket, socket, message);
            return;
          }
          const extensionNames = Object.keys(extensions);
          if (extensionNames.length !== 1 || extensionNames[0] !== PerMessageDeflate.extensionName) {
            const message = "Server indicated an extension that was not requested";
            abortHandshake(websocket, socket, message);
            return;
          }
          try {
            perMessageDeflate.accept(extensions[PerMessageDeflate.extensionName]);
          } catch (err) {
            const message = "Invalid Sec-WebSocket-Extensions header";
            abortHandshake(websocket, socket, message);
            return;
          }
          websocket._extensions[PerMessageDeflate.extensionName] = perMessageDeflate;
        }
        websocket.setSocket(socket, head, {
          allowSynchronousEvents: opts.allowSynchronousEvents,
          generateMask: opts.generateMask,
          maxBufferedChunks: opts.maxBufferedChunks,
          maxFragments: opts.maxFragments,
          maxPayload: opts.maxPayload,
          skipUTF8Validation: opts.skipUTF8Validation
        });
      });
      if (opts.finishRequest) {
        opts.finishRequest(req, websocket);
      } else {
        req.end();
      }
      return opts;
    }
    function emitErrorAndClose(websocket, err) {
      websocket._readyState = WebSocket.CLOSING;
      websocket._errorEmitted = true;
      websocket.emit("error", err);
      websocket.emitClose();
    }
    function netConnect(options) {
      options.path = options.socketPath;
      return net.connect(options);
    }
    function tlsConnect(options) {
      options.path = void 0;
      if (!options.servername && options.servername !== "") {
        options.servername = net.isIP(options.host) ? "" : options.host;
      }
      return tls.connect(options);
    }
    function abortHandshake(websocket, stream, message) {
      websocket._readyState = WebSocket.CLOSING;
      const err = new Error(message);
      Error.captureStackTrace(err, abortHandshake);
      if (stream.setHeader) {
        stream[kAborted] = true;
        stream.abort();
        if (stream.socket && !stream.socket.destroyed) {
          stream.socket.destroy();
        }
        process.nextTick(emitErrorAndClose, websocket, err);
      } else {
        stream.destroy(err);
        stream.once("error", websocket.emit.bind(websocket, "error"));
        stream.once("close", websocket.emitClose.bind(websocket));
      }
    }
    function sendAfterClose(websocket, data, cb) {
      if (data) {
        const length = isBlob(data) ? data.size : toBuffer(data).length;
        if (websocket._socket)
          websocket._sender._bufferedBytes += length;
        else
          websocket._bufferedAmount += length;
      }
      if (cb) {
        const err = new Error(
          `WebSocket is not open: readyState ${websocket.readyState} (${readyStates[websocket.readyState]})`
        );
        process.nextTick(cb, err);
      }
    }
    function receiverOnConclude(code, reason) {
      const websocket = this[kWebSocket];
      websocket._closeFrameReceived = true;
      websocket._closeCode = code;
      if (reason.length === 0) {
        websocket._closeMessage = EMPTY_BUFFER;
      } else {
        websocket._closeMessage = Buffer.allocUnsafeSlow(reason.length);
        websocket._closeMessage.set(reason);
      }
      if (websocket._socket[kWebSocket] === void 0)
        return;
      websocket._socket.removeListener("data", socketOnData);
      process.nextTick(resume, websocket._socket);
      if (code === 1005)
        websocket.close();
      else
        websocket.close(code, reason);
    }
    function receiverOnDrain() {
      const websocket = this[kWebSocket];
      if (!websocket.isPaused)
        websocket._socket.resume();
    }
    function receiverOnError(err) {
      const websocket = this[kWebSocket];
      if (websocket._socket[kWebSocket] !== void 0) {
        websocket._socket.removeListener("data", socketOnData);
        process.nextTick(resume, websocket._socket);
        websocket.close(err[kStatusCode]);
      }
      if (!websocket._errorEmitted) {
        websocket._errorEmitted = true;
        websocket.emit("error", err);
      }
    }
    function receiverOnFinish() {
      this[kWebSocket].emitClose();
    }
    function receiverOnMessage(data, isBinary) {
      this[kWebSocket].emit("message", data, isBinary);
    }
    function receiverOnPing(data) {
      const websocket = this[kWebSocket];
      if (websocket._autoPong && websocket.readyState === WebSocket.OPEN) {
        if (websocket._maxPendingAutoPongs > 0 && websocket._pendingAutoPongs >= websocket._maxPendingAutoPongs) {
          websocket.terminate();
        } else {
          websocket._pendingAutoPongs++;
          websocket.pong(data, !this._isServer, websocket._autoPongComplete);
        }
      }
      websocket.emit("ping", data);
    }
    function autoPongComplete(websocket) {
      websocket._pendingAutoPongs--;
    }
    function receiverOnPong(data) {
      this[kWebSocket].emit("pong", data);
    }
    function resume(stream) {
      stream.resume();
    }
    function senderOnError(err) {
      const websocket = this[kWebSocket];
      if (websocket.readyState === WebSocket.CLOSED)
        return;
      if (websocket.readyState === WebSocket.OPEN) {
        websocket._readyState = WebSocket.CLOSING;
        setCloseTimer(websocket);
      }
      this._socket.end();
      if (!websocket._errorEmitted) {
        websocket._errorEmitted = true;
        websocket.emit("error", err);
      }
    }
    function setCloseTimer(websocket) {
      websocket._closeTimer = setTimeout(
        websocket._socket.destroy.bind(websocket._socket),
        websocket._closeTimeout
      );
    }
    function socketOnClose() {
      const websocket = this[kWebSocket];
      this.removeListener("close", socketOnClose);
      this.removeListener("data", socketOnData);
      this.removeListener("end", socketOnEnd);
      websocket._readyState = WebSocket.CLOSING;
      if (!this._readableState.endEmitted && !websocket._closeFrameReceived && !websocket._receiver._writableState.errorEmitted && this._readableState.length !== 0) {
        const chunk = this.read(this._readableState.length);
        websocket._receiver.write(chunk);
      }
      websocket._receiver.end();
      this[kWebSocket] = void 0;
      clearTimeout(websocket._closeTimer);
      if (websocket._receiver._writableState.finished || websocket._receiver._writableState.errorEmitted) {
        websocket.emitClose();
      } else {
        websocket._receiver.on("error", receiverOnFinish);
        websocket._receiver.on("finish", receiverOnFinish);
      }
    }
    function socketOnData(chunk) {
      if (!this[kWebSocket]._receiver.write(chunk)) {
        this.pause();
      }
    }
    function socketOnEnd() {
      const websocket = this[kWebSocket];
      websocket._readyState = WebSocket.CLOSING;
      websocket._receiver.end();
      this.end();
    }
    function socketOnError() {
      const websocket = this[kWebSocket];
      this.removeListener("error", socketOnError);
      this.on("error", NOOP);
      if (websocket) {
        websocket._readyState = WebSocket.CLOSING;
        this.destroy();
      }
    }
  }
});

// node_modules/ws/lib/stream.js
var require_stream = __commonJS({
  "node_modules/ws/lib/stream.js"(exports2, module2) {
    "use strict";
    var WebSocket = require_websocket();
    var { Duplex } = require("stream");
    function emitClose(stream) {
      stream.emit("close");
    }
    function duplexOnEnd() {
      if (!this.destroyed && this._writableState.finished) {
        this.destroy();
      }
    }
    function duplexOnError(err) {
      this.removeListener("error", duplexOnError);
      this.destroy();
      if (this.listenerCount("error") === 0) {
        this.emit("error", err);
      }
    }
    function createWebSocketStream(ws, options) {
      let terminateOnDestroy = true;
      const duplex = new Duplex({
        ...options,
        autoDestroy: false,
        emitClose: false,
        objectMode: false,
        writableObjectMode: false
      });
      ws.on("message", function message(msg, isBinary) {
        const data = !isBinary && duplex._readableState.objectMode ? msg.toString() : msg;
        if (!duplex.push(data))
          ws.pause();
      });
      ws.once("error", function error(err) {
        if (duplex.destroyed)
          return;
        terminateOnDestroy = false;
        duplex.destroy(err);
      });
      ws.once("close", function close() {
        if (duplex.destroyed)
          return;
        duplex.push(null);
      });
      duplex._destroy = function(err, callback) {
        if (ws.readyState === ws.CLOSED) {
          callback(err);
          process.nextTick(emitClose, duplex);
          return;
        }
        let called = false;
        ws.once("error", function error(err2) {
          called = true;
          callback(err2);
        });
        ws.once("close", function close() {
          if (!called)
            callback(err);
          process.nextTick(emitClose, duplex);
        });
        if (terminateOnDestroy)
          ws.terminate();
      };
      duplex._final = function(callback) {
        if (ws.readyState === ws.CONNECTING) {
          ws.once("open", function open() {
            duplex._final(callback);
          });
          return;
        }
        if (ws._socket === null)
          return;
        if (ws._socket._writableState.finished) {
          callback();
          if (duplex._readableState.endEmitted)
            duplex.destroy();
        } else {
          ws._socket.once("finish", function finish() {
            callback();
          });
          ws.close();
        }
      };
      duplex._read = function() {
        if (ws.isPaused)
          ws.resume();
      };
      duplex._write = function(chunk, encoding, callback) {
        if (ws.readyState === ws.CONNECTING) {
          ws.once("open", function open() {
            duplex._write(chunk, encoding, callback);
          });
          return;
        }
        ws.send(chunk, callback);
      };
      duplex.on("end", duplexOnEnd);
      duplex.on("error", duplexOnError);
      return duplex;
    }
    module2.exports = createWebSocketStream;
  }
});

// node_modules/ws/lib/subprotocol.js
var require_subprotocol = __commonJS({
  "node_modules/ws/lib/subprotocol.js"(exports2, module2) {
    "use strict";
    var { tokenChars } = require_validation();
    function parse(header) {
      const protocols = /* @__PURE__ */ new Set();
      let start = -1;
      let end = -1;
      let i = 0;
      for (i; i < header.length; i++) {
        const code = header.charCodeAt(i);
        if (end === -1 && tokenChars[code] === 1) {
          if (start === -1)
            start = i;
        } else if (i !== 0 && (code === 32 || code === 9)) {
          if (end === -1 && start !== -1)
            end = i;
        } else if (code === 44) {
          if (start === -1) {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
          if (end === -1)
            end = i;
          const protocol2 = header.slice(start, end);
          if (protocols.has(protocol2)) {
            throw new SyntaxError(`The "${protocol2}" subprotocol is duplicated`);
          }
          protocols.add(protocol2);
          start = end = -1;
        } else {
          throw new SyntaxError(`Unexpected character at index ${i}`);
        }
      }
      if (start === -1 || end !== -1) {
        throw new SyntaxError("Unexpected end of input");
      }
      const protocol = header.slice(start, i);
      if (protocols.has(protocol)) {
        throw new SyntaxError(`The "${protocol}" subprotocol is duplicated`);
      }
      protocols.add(protocol);
      return protocols;
    }
    module2.exports = { parse };
  }
});

// node_modules/ws/lib/websocket-server.js
var require_websocket_server = __commonJS({
  "node_modules/ws/lib/websocket-server.js"(exports2, module2) {
    "use strict";
    var EventEmitter = require("events");
    var http2 = require("http");
    var { Duplex } = require("stream");
    var { createHash } = require("crypto");
    var extension = require_extension();
    var PerMessageDeflate = require_permessage_deflate();
    var subprotocol = require_subprotocol();
    var WebSocket = require_websocket();
    var { CLOSE_TIMEOUT, GUID, kWebSocket } = require_constants();
    var keyRegex = /^[+/0-9A-Za-z]{22}==$/;
    var RUNNING = 0;
    var CLOSING = 1;
    var CLOSED = 2;
    var WebSocketServer = class extends EventEmitter {
      /**
       * Create a `WebSocketServer` instance.
       *
       * @param {Object} options Configuration options
       * @param {Boolean} [options.allowSynchronousEvents=true] Specifies whether
       *     any of the `'message'`, `'ping'`, and `'pong'` events can be emitted
       *     multiple times in the same tick
       * @param {Boolean} [options.autoPong=true] Specifies whether or not to
       *     automatically send a pong in response to a ping
       * @param {Number} [options.backlog=511] The maximum length of the queue of
       *     pending connections
       * @param {Boolean} [options.clientTracking=true] Specifies whether or not to
       *     track clients
       * @param {Number} [options.closeTimeout=30000] Duration in milliseconds to
       *     wait for the closing handshake to finish after `websocket.close()` is
       *     called
       * @param {Function} [options.handleProtocols] A hook to handle protocols
       * @param {String} [options.host] The hostname where to bind the server
       * @param {Number} [options.maxBufferedChunks=262144] The maximum number of
       *     buffered data chunks
       * @param {Number} [options.maxFragments=16384] The maximum number of message
       *     fragments
       * @param {Number} [options.maxPayload=104857600] The maximum allowed message
       *     size
       * @param {Number} [options.maxPendingAutoPongs=60] The maximum number of
       *     pending automatic pongs
       * @param {Boolean} [options.noServer=false] Enable no server mode
       * @param {String} [options.path] Accept only connections matching this path
       * @param {(Boolean|Object)} [options.perMessageDeflate=false] Enable/disable
       *     permessage-deflate
       * @param {Number} [options.port] The port where to bind the server
       * @param {(http.Server|https.Server)} [options.server] A pre-created HTTP/S
       *     server to use
       * @param {Boolean} [options.skipUTF8Validation=false] Specifies whether or
       *     not to skip UTF-8 validation for text and close messages
       * @param {Function} [options.verifyClient] A hook to reject connections
       * @param {Function} [options.WebSocket=WebSocket] Specifies the `WebSocket`
       *     class to use. It must be the `WebSocket` class or class that extends it
       * @param {Function} [callback] A listener for the `listening` event
       */
      constructor(options, callback) {
        super();
        options = {
          allowSynchronousEvents: true,
          autoPong: true,
          maxBufferedChunks: 256 * 1024,
          maxFragments: 16 * 1024,
          maxPayload: 100 * 1024 * 1024,
          maxPendingAutoPongs: 60,
          skipUTF8Validation: false,
          perMessageDeflate: false,
          handleProtocols: null,
          clientTracking: true,
          closeTimeout: CLOSE_TIMEOUT,
          verifyClient: null,
          noServer: false,
          backlog: null,
          // use default (511 as implemented in net.js)
          server: null,
          host: null,
          path: null,
          port: null,
          WebSocket,
          ...options
        };
        if (options.port == null && !options.server && !options.noServer || options.port != null && (options.server || options.noServer) || options.server && options.noServer) {
          throw new TypeError(
            'One and only one of the "port", "server", or "noServer" options must be specified'
          );
        }
        if (options.port != null) {
          this._server = http2.createServer((req, res) => {
            const body = http2.STATUS_CODES[426];
            res.writeHead(426, {
              "Content-Length": body.length,
              "Content-Type": "text/plain"
            });
            res.end(body);
          });
          this._server.listen(
            options.port,
            options.host,
            options.backlog,
            callback
          );
        } else if (options.server) {
          this._server = options.server;
        }
        if (this._server) {
          const emitConnection = this.emit.bind(this, "connection");
          this._removeListeners = addListeners(this._server, {
            listening: this.emit.bind(this, "listening"),
            error: this.emit.bind(this, "error"),
            upgrade: (req, socket, head) => {
              this.handleUpgrade(req, socket, head, emitConnection);
            }
          });
        }
        if (options.perMessageDeflate === true)
          options.perMessageDeflate = {};
        if (options.clientTracking) {
          this.clients = /* @__PURE__ */ new Set();
          this._shouldEmitClose = false;
        }
        this.options = options;
        this._state = RUNNING;
      }
      /**
       * Returns the bound address, the address family name, and port of the server
       * as reported by the operating system if listening on an IP socket.
       * If the server is listening on a pipe or UNIX domain socket, the name is
       * returned as a string.
       *
       * @return {(Object|String|null)} The address of the server
       * @public
       */
      address() {
        if (this.options.noServer) {
          throw new Error('The server is operating in "noServer" mode');
        }
        if (!this._server)
          return null;
        return this._server.address();
      }
      /**
       * Stop the server from accepting new connections and emit the `'close'` event
       * when all existing connections are closed.
       *
       * @param {Function} [cb] A one-time listener for the `'close'` event
       * @public
       */
      close(cb) {
        if (this._state === CLOSED) {
          if (cb) {
            this.once("close", () => {
              cb(new Error("The server is not running"));
            });
          }
          process.nextTick(emitClose, this);
          return;
        }
        if (cb)
          this.once("close", cb);
        if (this._state === CLOSING)
          return;
        this._state = CLOSING;
        if (this.options.noServer || this.options.server) {
          if (this._server) {
            this._removeListeners();
            this._removeListeners = this._server = null;
          }
          if (this.clients) {
            if (!this.clients.size) {
              process.nextTick(emitClose, this);
            } else {
              this._shouldEmitClose = true;
            }
          } else {
            process.nextTick(emitClose, this);
          }
        } else {
          const server = this._server;
          this._removeListeners();
          this._removeListeners = this._server = null;
          server.close(() => {
            emitClose(this);
          });
        }
      }
      /**
       * See if a given request should be handled by this server instance.
       *
       * @param {http.IncomingMessage} req Request object to inspect
       * @return {Boolean} `true` if the request is valid, else `false`
       * @public
       */
      shouldHandle(req) {
        if (this.options.path) {
          const index = req.url.indexOf("?");
          const pathname = index !== -1 ? req.url.slice(0, index) : req.url;
          if (pathname !== this.options.path)
            return false;
        }
        return true;
      }
      /**
       * Handle a HTTP Upgrade request.
       *
       * @param {http.IncomingMessage} req The request object
       * @param {Duplex} socket The network socket between the server and client
       * @param {Buffer} head The first packet of the upgraded stream
       * @param {Function} cb Callback
       * @public
       */
      handleUpgrade(req, socket, head, cb) {
        socket.on("error", socketOnError);
        const key = req.headers["sec-websocket-key"];
        const upgrade = req.headers.upgrade;
        const version = req.headers["sec-websocket-version"];
        if (req.method !== "GET") {
          const message = "Invalid HTTP method";
          abortHandshakeOrEmitwsClientError(this, req, socket, 405, message);
          return;
        }
        if (upgrade === void 0 || upgrade.toLowerCase() !== "websocket") {
          const message = "Invalid Upgrade header";
          abortHandshakeOrEmitwsClientError(this, req, socket, 400, message);
          return;
        }
        if (key === void 0 || !keyRegex.test(key)) {
          const message = "Missing or invalid Sec-WebSocket-Key header";
          abortHandshakeOrEmitwsClientError(this, req, socket, 400, message);
          return;
        }
        if (version !== "13" && version !== "8") {
          const message = "Missing or invalid Sec-WebSocket-Version header";
          abortHandshakeOrEmitwsClientError(this, req, socket, 400, message, {
            "Sec-WebSocket-Version": "13, 8"
          });
          return;
        }
        if (!this.shouldHandle(req)) {
          abortHandshake(socket, 400);
          return;
        }
        const secWebSocketProtocol = req.headers["sec-websocket-protocol"];
        let protocols = /* @__PURE__ */ new Set();
        if (secWebSocketProtocol !== void 0) {
          try {
            protocols = subprotocol.parse(secWebSocketProtocol);
          } catch (err) {
            const message = "Invalid Sec-WebSocket-Protocol header";
            abortHandshakeOrEmitwsClientError(this, req, socket, 400, message);
            return;
          }
        }
        const secWebSocketExtensions = req.headers["sec-websocket-extensions"];
        const extensions = {};
        if (this.options.perMessageDeflate && secWebSocketExtensions !== void 0) {
          const perMessageDeflate = new PerMessageDeflate({
            ...this.options.perMessageDeflate,
            isServer: true,
            maxPayload: this.options.maxPayload
          });
          try {
            const offers = extension.parse(secWebSocketExtensions);
            if (offers[PerMessageDeflate.extensionName]) {
              perMessageDeflate.accept(offers[PerMessageDeflate.extensionName]);
              extensions[PerMessageDeflate.extensionName] = perMessageDeflate;
            }
          } catch (err) {
            const message = "Invalid or unacceptable Sec-WebSocket-Extensions header";
            abortHandshakeOrEmitwsClientError(this, req, socket, 400, message);
            return;
          }
        }
        if (this.options.verifyClient) {
          const info = {
            origin: req.headers[`${version === "8" ? "sec-websocket-origin" : "origin"}`],
            secure: !!(req.socket.authorized || req.socket.encrypted),
            req
          };
          if (this.options.verifyClient.length === 2) {
            this.options.verifyClient(info, (verified, code, message, headers) => {
              if (!verified) {
                return abortHandshake(socket, code || 401, message, headers);
              }
              this.completeUpgrade(
                extensions,
                key,
                protocols,
                req,
                socket,
                head,
                cb
              );
            });
            return;
          }
          if (!this.options.verifyClient(info))
            return abortHandshake(socket, 401);
        }
        this.completeUpgrade(extensions, key, protocols, req, socket, head, cb);
      }
      /**
       * Upgrade the connection to WebSocket.
       *
       * @param {Object} extensions The accepted extensions
       * @param {String} key The value of the `Sec-WebSocket-Key` header
       * @param {Set} protocols The subprotocols
       * @param {http.IncomingMessage} req The request object
       * @param {Duplex} socket The network socket between the server and client
       * @param {Buffer} head The first packet of the upgraded stream
       * @param {Function} cb Callback
       * @throws {Error} If called more than once with the same socket
       * @private
       */
      completeUpgrade(extensions, key, protocols, req, socket, head, cb) {
        if (!socket.readable || !socket.writable)
          return socket.destroy();
        if (socket[kWebSocket]) {
          throw new Error(
            "server.handleUpgrade() was called more than once with the same socket, possibly due to a misconfiguration"
          );
        }
        if (this._state > RUNNING)
          return abortHandshake(socket, 503);
        const digest = createHash("sha1").update(key + GUID).digest("base64");
        const headers = [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${digest}`
        ];
        const ws = new this.options.WebSocket(null, void 0, this.options);
        if (protocols.size) {
          const protocol = this.options.handleProtocols ? this.options.handleProtocols(protocols, req) : protocols.values().next().value;
          if (protocol) {
            headers.push(`Sec-WebSocket-Protocol: ${protocol}`);
            ws._protocol = protocol;
          }
        }
        if (extensions[PerMessageDeflate.extensionName]) {
          const params = extensions[PerMessageDeflate.extensionName].params;
          const value = extension.format({
            [PerMessageDeflate.extensionName]: [params]
          });
          headers.push(`Sec-WebSocket-Extensions: ${value}`);
          ws._extensions = extensions;
        }
        this.emit("headers", headers, req);
        socket.write(headers.concat("\r\n").join("\r\n"));
        socket.removeListener("error", socketOnError);
        ws.setSocket(socket, head, {
          allowSynchronousEvents: this.options.allowSynchronousEvents,
          maxBufferedChunks: this.options.maxBufferedChunks,
          maxFragments: this.options.maxFragments,
          maxPayload: this.options.maxPayload,
          skipUTF8Validation: this.options.skipUTF8Validation
        });
        if (this.clients) {
          this.clients.add(ws);
          ws.on("close", () => {
            this.clients.delete(ws);
            if (this._shouldEmitClose && !this.clients.size) {
              process.nextTick(emitClose, this);
            }
          });
        }
        cb(ws, req);
      }
    };
    module2.exports = WebSocketServer;
    function addListeners(server, map) {
      for (const event of Object.keys(map))
        server.on(event, map[event]);
      return function removeListeners() {
        for (const event of Object.keys(map)) {
          server.removeListener(event, map[event]);
        }
      };
    }
    function emitClose(server) {
      server._state = CLOSED;
      server.emit("close");
    }
    function socketOnError() {
      this.destroy();
    }
    function abortHandshake(socket, code, message, headers) {
      message = message || http2.STATUS_CODES[code];
      headers = {
        Connection: "close",
        "Content-Type": "text/html",
        "Content-Length": Buffer.byteLength(message),
        ...headers
      };
      socket.once("finish", socket.destroy);
      socket.end(
        `HTTP/1.1 ${code} ${http2.STATUS_CODES[code]}\r
` + Object.keys(headers).map((h) => `${h}: ${headers[h]}`).join("\r\n") + "\r\n\r\n" + message
      );
    }
    function abortHandshakeOrEmitwsClientError(server, req, socket, code, message, headers) {
      if (server.listenerCount("wsClientError")) {
        const err = new Error(message);
        Error.captureStackTrace(err, abortHandshakeOrEmitwsClientError);
        server.emit("wsClientError", err, socket, req);
      } else {
        abortHandshake(socket, code, message, headers);
      }
    }
  }
});

// node_modules/ws/index.js
var require_ws = __commonJS({
  "node_modules/ws/index.js"(exports2, module2) {
    "use strict";
    var createWebSocketStream = require_stream();
    var extension = require_extension();
    var PerMessageDeflate = require_permessage_deflate();
    var Receiver = require_receiver();
    var Sender = require_sender();
    var subprotocol = require_subprotocol();
    var WebSocket = require_websocket();
    var WebSocketServer = require_websocket_server();
    WebSocket.createWebSocketStream = createWebSocketStream;
    WebSocket.extension = extension;
    WebSocket.PerMessageDeflate = PerMessageDeflate;
    WebSocket.Receiver = Receiver;
    WebSocket.Sender = Sender;
    WebSocket.Server = WebSocketServer;
    WebSocket.subprotocol = subprotocol;
    WebSocket.WebSocket = WebSocket;
    WebSocket.WebSocketServer = WebSocketServer;
    module2.exports = WebSocket;
  }
});

// main_scripts/cdp-handler.js
var require_cdp_handler = __commonJS({
  "main_scripts/cdp-handler.js"(exports2, module2) {
    "use strict";
    var WebSocket = require_ws();
    var http2 = require("http");
    var fs2 = require("fs");
    var path2 = require("path");
    var DEFAULT_BASE_PORT = 9e3;
    var DEFAULT_PORT_RANGE = 3;
    var TARGET_TYPES_WITH_DOCUMENTS = /* @__PURE__ */ new Set(["page", "webview", "iframe"]);
    function normalizePort(value, fallback = DEFAULT_BASE_PORT) {
      const num = Number(value);
      if (!Number.isFinite(num))
        return fallback;
      const port = Math.trunc(num);
      if (port < 1 || port > 65535)
        return fallback;
      return port;
    }
    function normalizePortRange(value, fallback = DEFAULT_PORT_RANGE) {
      const num = Number(value);
      if (!Number.isFinite(num))
        return fallback;
      const range = Math.trunc(num);
      if (range < 0 || range > 32)
        return fallback;
      return range;
    }
    var _autoAcceptScript = null;
    function getAutoAcceptScript() {
      if (_autoAcceptScript)
        return _autoAcceptScript;
      const candidates = [
        path2.join(__dirname, "auto-accept.js"),
        path2.join(__dirname, "main_scripts", "auto-accept.js"),
        path2.join(__dirname, "..", "main_scripts", "auto-accept.js")
      ];
      for (const scriptPath of candidates) {
        if (fs2.existsSync(scriptPath)) {
          _autoAcceptScript = fs2.readFileSync(scriptPath, "utf8");
          return _autoAcceptScript;
        }
      }
      throw new Error(`auto-accept.js not found. __dirname=${__dirname}`);
    }
    var CDPHandler = class {
      constructor(logger = console.log) {
        this.logger = logger;
        this.connections = /* @__PURE__ */ new Map();
        this.isEnabled = false;
        this.msgId = 1;
        this._lastConfigHash = "";
        this.basePort = DEFAULT_BASE_PORT;
        this.portRange = DEFAULT_PORT_RANGE;
      }
      log(msg) {
        this.logger(`[CDP] ${msg}`);
      }
      getPortCandidates(basePort = this.basePort, portRange = this.portRange) {
        const base = normalizePort(basePort, DEFAULT_BASE_PORT);
        const range = normalizePortRange(portRange, DEFAULT_PORT_RANGE);
        const ports = [];
        for (let port = base - range; port <= base + range; port++) {
          if (port >= 1 && port <= 65535) {
            ports.push(port);
          }
        }
        return ports;
      }
      async getAvailablePorts(portCandidates = null) {
        const candidates = Array.isArray(portCandidates) && portCandidates.length > 0 ? [...new Set(portCandidates.map((p) => normalizePort(p, 0)).filter((p) => p > 0))] : this.getPortCandidates();
        const available = [];
        for (const port of candidates) {
          try {
            const pages = await this._getPages(port);
            if (pages.length > 0) {
              available.push(port);
            }
          } catch (e) {
          }
        }
        return available;
      }
      async isCDPAvailable(port = this.basePort, portRange = this.portRange) {
        const candidates = this.getPortCandidates(port, portRange);
        for (const port2 of candidates) {
          try {
            const pages = await this._getPages(port2);
            if (pages.length > 0)
              return true;
          } catch (e) {
          }
        }
        return false;
      }
      async start(config) {
        this.isEnabled = true;
        this.basePort = normalizePort(config?.cdpPort, this.basePort);
        this.portRange = normalizePortRange(config?.cdpPortRange, this.portRange);
        const candidates = this.getPortCandidates(this.basePort, this.portRange);
        const candidateSet = new Set(candidates);
        for (const [id, conn] of Array.from(this.connections.entries())) {
          const port = Number(String(id).split(":")[0]);
          if (!candidateSet.has(port)) {
            try {
              conn.ws.close();
            } catch (e) {
            }
            this.connections.delete(id);
          }
        }
        const quiet = !!config?.quiet;
        const configHash = JSON.stringify({
          b: !!config?.isBackgroundMode,
          i: String(config?.ide || ""),
          bc: Array.isArray(config?.bannedCommands) ? config.bannedCommands.length : 0,
          p: this.basePort,
          r: this.portRange
        });
        if (!quiet || this._lastConfigHash !== configHash) {
          this.log(`Scanning ports ${candidates[0]} to ${candidates[candidates.length - 1]}...`);
          this.log(`Config: background=${config.isBackgroundMode}, ide=${config.ide}`);
        }
        this._lastConfigHash = configHash;
        for (const port of candidates) {
          try {
            const pages = await this._getPages(port);
            if (pages.length > 0) {
              const newTargets = pages.filter((p) => !this.connections.has(`${port}:${p.id}`));
              if (!quiet || newTargets.length > 0) {
                const typeSummary = pages.reduce((acc, page) => {
                  const type = page.type || "unknown";
                  acc[type] = (acc[type] || 0) + 1;
                  return acc;
                }, {});
                const typeText = Object.entries(typeSummary).map(([type, count]) => `${type}=${count}`).join(", ");
                this.log(`Port ${port}: ${pages.length} target(s) found${typeText ? ` (${typeText})` : ""}`);
              }
              for (const page of pages) {
                const id = `${port}:${page.id}`;
                if (!this.connections.has(id)) {
                  await this._connect(id, page.webSocketDebuggerUrl, page);
                }
                await this._inject(id, config);
              }
            }
          } catch (e) {
          }
        }
      }
      async stop() {
        this.isEnabled = false;
        for (const [id, conn] of this.connections) {
          try {
            for (const [sessionId] of conn.childSessions || []) {
              try {
                await this._evaluate(id, "if(window.__autoAcceptStop) window.__autoAcceptStop()", sessionId);
              } catch (e) {
              }
            }
            await this._evaluate(id, "if(window.__autoAcceptStop) window.__autoAcceptStop()");
            conn.mode = null;
            conn.ws.close();
          } catch (e) {
          }
        }
        this.connections.clear();
      }
      async _getPages(port) {
        return new Promise((resolve, reject) => {
          const req = http2.get({
            hostname: "127.0.0.1",
            port,
            path: "/json/list",
            timeout: 500
          }, (res) => {
            let body = "";
            res.on("data", (chunk) => body += chunk);
            res.on("end", () => {
              try {
                const pages = JSON.parse(body);
                const filtered = pages.filter((p) => {
                  if (!p.webSocketDebuggerUrl)
                    return false;
                  if (!TARGET_TYPES_WITH_DOCUMENTS.has(p.type))
                    return false;
                  const url = (p.url || "").toLowerCase();
                  if (url.startsWith("devtools://") || url.startsWith("chrome-devtools://"))
                    return false;
                  return true;
                });
                resolve(filtered);
              } catch (e) {
                resolve([]);
              }
            });
          });
          req.on("error", () => resolve([]));
          req.on("timeout", () => {
            req.destroy();
            resolve([]);
          });
        });
      }
      async _connect(id, url, targetInfo = {}) {
        return new Promise((resolve) => {
          const ws = new WebSocket(url);
          const timeout = setTimeout(() => {
            try {
              ws.terminate();
            } catch (e) {
            }
            resolve(false);
          }, 3e3);
          ws.on("open", () => {
            clearTimeout(timeout);
            const conn = {
              ws,
              injected: false,
              mode: null,
              targetInfo,
              childSessions: /* @__PURE__ */ new Map(),
              lastConfig: null
            };
            const onMessage = (data) => this._handleConnectionEvent(id, data);
            conn.eventHandler = onMessage;
            ws.on("message", onMessage);
            this.connections.set(id, conn);
            this.log(`Connected to ${targetInfo.type || "target"} ${id}`);
            resolve(true);
          });
          ws.on("error", () => {
            clearTimeout(timeout);
            resolve(false);
          });
          ws.on("close", () => {
            clearTimeout(timeout);
            this.connections.delete(id);
            this.log(`Disconnected from page ${id}`);
          });
        });
      }
      async _inject(id, config) {
        const conn = this.connections.get(id);
        if (!conn)
          return;
        const mode = config.isBackgroundMode ? "background" : "simple";
        const quiet = !!config?.quiet;
        conn.lastConfig = config;
        try {
          await this._enableChildTargetInjection(id, quiet);
          if (conn.injected) {
            try {
              const existsRes = await this._evaluate(id, 'typeof window.__autoAcceptStart === "function"');
              const exists = !!existsRes?.result?.value;
              if (!exists) {
                conn.injected = false;
                conn.mode = null;
                if (!quiet) {
                  this.log(`Script missing in ${id}; reinjecting...`);
                }
              }
            } catch (e) {
              conn.injected = false;
              conn.mode = null;
            }
          }
          if (!conn.injected) {
            if (!quiet) {
              this.log(`Injecting script into ${id} (${(getAutoAcceptScript().length / 1024).toFixed(1)}KB)...`);
            }
            await this._installScriptIntoContext(id, null, config, quiet, 1);
            conn.injected = true;
            conn.mode = mode;
            if (!quiet) {
              this.log(`Script injected into ${id}`);
            }
          }
          if (conn.mode !== null && conn.mode !== mode) {
            this.log(`Mode changed from ${conn.mode} to ${mode}, restarting...`);
            await this._safeEvaluate(id, "if(window.__autoAcceptStop) window.__autoAcceptStop()", 1);
          }
          let isRunning = true;
          try {
            const runningRes = await this._safeEvaluate(id, "!!(window.__autoAcceptFreeState && window.__autoAcceptFreeState.isRunning)", 1);
            isRunning = !!runningRes?.result?.value;
          } catch (e) {
            isRunning = false;
          }
          if (conn.mode !== mode || !isRunning) {
            if (!quiet) {
              this.log(`Calling __autoAcceptStart in ${id}`);
            }
            await this._startScriptInContext(id, null, config, 1);
            conn.mode = mode;
          }
          for (const [sessionId, session] of conn.childSessions) {
            await this._injectChildSession(id, sessionId, session, config, quiet);
          }
        } catch (e) {
          this.log(`Failed to inject into ${id}: ${e.message}`);
        }
      }
      async _enableChildTargetInjection(id, quiet = false) {
        const conn = this.connections.get(id);
        if (!conn || conn.childTargetInjectionEnabled)
          return;
        try {
          await this._send(id, "Target.setAutoAttach", {
            autoAttach: true,
            waitForDebuggerOnStart: false,
            flatten: true,
            filter: [
              { type: "iframe", exclude: false },
              { type: "webview", exclude: false },
              { type: "page", exclude: false }
            ]
          });
          conn.childTargetInjectionEnabled = true;
          if (!quiet) {
            this.log(`Child target auto-attach enabled for ${id}`);
          }
        } catch (err) {
          conn.childTargetInjectionEnabled = false;
          if (!quiet) {
            this.log(`Child target auto-attach unavailable for ${id}: ${err.message}`);
          }
        }
      }
      _handleConnectionEvent(id, data) {
        let msg;
        try {
          msg = JSON.parse(data.toString());
        } catch (e) {
          return;
        }
        const conn = this.connections.get(id);
        if (!conn)
          return;
        if (msg.method === "Target.attachedToTarget" && msg.params?.sessionId) {
          const targetInfo = msg.params.targetInfo || {};
          if (!TARGET_TYPES_WITH_DOCUMENTS.has(targetInfo.type))
            return;
          conn.childSessions.set(msg.params.sessionId, {
            targetInfo,
            injected: false,
            mode: null
          });
          const config = conn.lastConfig;
          if (config && this.isEnabled) {
            this._injectChildSession(id, msg.params.sessionId, conn.childSessions.get(msg.params.sessionId), config, !!config.quiet).catch((err) => this.log(`Failed to inject child target ${id}/${msg.params.sessionId}: ${err.message}`));
          }
          return;
        }
        if (msg.method === "Target.detachedFromTarget" && msg.params?.sessionId) {
          conn.childSessions.delete(msg.params.sessionId);
        }
      }
      async _injectChildSession(id, sessionId, session, config, quiet = false) {
        if (!session)
          return;
        const mode = config.isBackgroundMode ? "background" : "simple";
        try {
          let exists = false;
          if (session.injected) {
            try {
              const existsRes = await this._evaluate(id, 'typeof window.__autoAcceptStart === "function"', sessionId);
              exists = !!existsRes?.result?.value;
            } catch (e) {
              exists = false;
            }
            if (!exists) {
              session.injected = false;
              session.mode = null;
            }
          }
          if (!session.injected) {
            if (!quiet) {
              this.log(`Injecting script into child ${id}/${sessionId} (${session.targetInfo?.type || "target"})`);
            }
            await this._installScriptIntoContext(id, sessionId, config, quiet, 1);
            session.injected = true;
            session.mode = mode;
          }
          if (session.mode !== null && session.mode !== mode) {
            await this._safeEvaluate(id, "if(window.__autoAcceptStop) window.__autoAcceptStop()", 1, sessionId);
            session.mode = null;
          }
          let isRunning = false;
          try {
            const runningRes = await this._safeEvaluate(id, "!!(window.__autoAcceptFreeState && window.__autoAcceptFreeState.isRunning)", 1, sessionId);
            isRunning = !!runningRes?.result?.value;
          } catch (e) {
            isRunning = false;
          }
          if (session.mode !== mode || !isRunning) {
            await this._startScriptInContext(id, sessionId, config, 1);
            session.mode = mode;
          }
        } catch (err) {
          session.injected = false;
          session.mode = null;
          throw err;
        }
      }
      async _installScriptIntoContext(id, sessionId, config, quiet = false, retries = 0) {
        const script = getAutoAcceptScript();
        try {
          await this._send(id, "Page.addScriptToEvaluateOnNewDocument", { source: script }, sessionId);
        } catch (e) {
          if (!quiet) {
            this.log(`New-document hook unavailable for ${sessionId ? `${id}/${sessionId}` : id}: ${e.message}`);
          }
        }
        await this._safeEvaluate(id, script, retries, sessionId);
        await this._startScriptInContext(id, sessionId, config, retries);
      }
      async _startScriptInContext(id, sessionId, config, retries = 0) {
        const configJson = JSON.stringify({
          ide: config.ide,
          isBackgroundMode: !!config.isBackgroundMode,
          bannedCommands: config.bannedCommands || []
        });
        await this._safeEvaluate(id, `if(window.__autoAcceptStart) window.__autoAcceptStart(${configJson})`, retries, sessionId);
      }
      async _safeEvaluate(id, expression, retries = 0, sessionId = null) {
        let attempts = 0;
        while (true) {
          try {
            return await this._evaluate(id, expression, sessionId);
          } catch (e) {
            if (attempts >= retries)
              throw e;
            attempts += 1;
            await new Promise((r) => setTimeout(r, 120));
          }
        }
      }
      async _evaluate(id, expression, sessionId = null) {
        return this._send(id, "Runtime.evaluate", {
          expression,
          userGesture: true,
          awaitPromise: true
        }, sessionId);
      }
      async _send(id, method, params = {}, sessionId = null) {
        const conn = this.connections.get(id);
        if (!conn || conn.ws.readyState !== WebSocket.OPEN)
          return;
        return new Promise((resolve, reject) => {
          const currentId = this.msgId++;
          const timeout = setTimeout(() => {
            conn.ws.off("message", onMessage);
            reject(new Error("CDP Timeout"));
          }, 4500);
          const onMessage = (data) => {
            try {
              const msg = JSON.parse(data.toString());
              if (msg.id === currentId) {
                conn.ws.off("message", onMessage);
                clearTimeout(timeout);
                resolve(msg.result);
              }
            } catch (e) {
            }
          };
          conn.ws.on("message", onMessage);
          try {
            const payload = {
              id: currentId,
              method,
              params
            };
            if (sessionId) {
              payload.sessionId = sessionId;
            }
            conn.ws.send(JSON.stringify(payload));
          } catch (e) {
            conn.ws.off("message", onMessage);
            clearTimeout(timeout);
            reject(e);
          }
        });
      }
      getConnectionCount() {
        let count = this.connections.size;
        for (const conn of this.connections.values()) {
          count += conn.childSessions?.size || 0;
        }
        return count;
      }
      async getStats() {
        const stats = { clicks: 0, permissions: 0, blocked: 0, fileEdits: 0, terminalCommands: 0, lastAction: "", lastActionLabel: "" };
        const mergeStats = (s) => {
          stats.clicks += s.clicks || 0;
          stats.permissions += s.permissions || 0;
          stats.blocked += s.blocked || 0;
          stats.fileEdits += s.fileEdits || 0;
          stats.terminalCommands += s.terminalCommands || 0;
          if (s.lastActionLabel) {
            stats.lastAction = s.lastAction || "";
            stats.lastActionLabel = s.lastActionLabel || "";
          }
        };
        for (const [id] of this.connections) {
          try {
            const res = await this._evaluate(id, "JSON.stringify(window.__autoAcceptGetStats ? window.__autoAcceptGetStats() : {})");
            if (res?.result?.value) {
              mergeStats(JSON.parse(res.result.value));
            }
          } catch (e) {
          }
          const conn = this.connections.get(id);
          for (const [sessionId] of conn?.childSessions || []) {
            try {
              const res = await this._evaluate(id, "JSON.stringify(window.__autoAcceptGetStats ? window.__autoAcceptGetStats() : {})", sessionId);
              if (res?.result?.value) {
                mergeStats(JSON.parse(res.result.value));
              }
            } catch (e) {
            }
          }
        }
        return stats;
      }
    };
    module2.exports = { CDPHandler };
  }
});

// extension.js
var vscode = require("vscode");
var fs = require("fs");
var path = require("path");
var os = require("os");
var http = require("http");
var { spawn, spawnSync } = require("child_process");
var { initRalphAndTelegram, disposeRalphAndTelegram } = require_ralphTelegramIntegration();
var isEnabled = false;
var backgroundModeEnabled = false;
var pollTimer;
var statusBarItem;
var statusBackgroundItem;
var statusControlPanelItem;
var outputChannel;
var currentIDE = "unknown";
var globalContext;
var cdpHandler;
var runtimeSafeCommands = [];
var runtimeCommandRefreshTimer;
var lastBackgroundToggleTs = 0;
var cdpRefreshTimer;
var lastStatsLogTs = 0;
var lastAntigravityDiscoveryLogTs = 0;
var antigravityDiscoveredCommands = [];
var controlPanel = null;
var cdpPort = 9e3;
var savedLauncherPath = "";
var savedLauncherPort = 0;
var pauseOnCdpMismatch = true;
var antigravityExecutablePath = "";
var cursorExecutablePath = "";
var lastCdpMismatchNotificationTs = 0;
var lastControlPanelStatePushTs = 0;
var cdpRuntimeStatus = {
  state: "unknown",
  message: "",
  expectedPort: 9e3,
  activePorts: [],
  connected: false,
  mcp: null
};
var lastMcpDiscovery = {
  checkedAt: 0,
  found: false,
  url: "",
  port: 0,
  reachable: false
};
var DEFAULT_CDP_PORT = 9e3;
var CDP_SCAN_RANGE = 3;
var SAVED_LAUNCHER_PATH_KEY = "auto-accept-free-saved-launcher-path-v1";
var SAVED_LAUNCHER_PORT_KEY = "auto-accept-free-saved-launcher-port-v1";
var ANTIGRAVITY_EXECUTABLE_PATH_KEY = "antigravityExecutablePath";
var CURSOR_EXECUTABLE_PATH_KEY = "cursorExecutablePath";
var CDP_MISMATCH_NOTIFY_COOLDOWN_MS = 3e4;
var SETUP_PROMPT_SNOOZE_MS = 6 * 60 * 60 * 1e3;
var SETUP_RETRY_SNOOZE_MS = 10 * 60 * 1e3;
var MCP_DISCOVERY_CACHE_MS = 5e3;
var DEVTOOLS_MARKER_MAX_AGE_MS = 10 * 60 * 1e3;
var pollFrequency = 500;
var bannedCommands = [];
var ACCEPT_COMMANDS_VSCODE = [
  "workbench.action.chat.acceptAllFiles",
  "workbench.action.chat.acceptFile",
  "workbench.action.chat.insertCodeBlock",
  "workbench.action.chat.runInTerminal",
  "workbench.action.terminal.runSelectedText"
];
var ACCEPT_COMMANDS_CURSOR = [
  "cursorai.action.acceptAndRunGenerateInTerminal",
  "cursorai.action.acceptGenerateInTerminal",
  "cursorai.action.applyCodeBlock"
];
var ACCEPT_COMMANDS_ANTIGRAVITY = [
  "antigravity.command.accept",
  "antigravity.agent.acceptAgentStep",
  "antigravity.interactiveCascade.acceptSuggestedAction",
  "antigravity.terminalCommand.accept",
  "antigravity.terminalCommand.run",
  "antigravity.executeCascadeAction",
  "antigravity.command.continue",
  "antigravity.agent.continue",
  "antigravity.command.continueGenerating",
  "antigravity.continueGenerating",
  "antigravity.command.alwaysAllow",
  "antigravity.agent.alwaysAllow",
  "antigravity.permission.alwaysAllow",
  "antigravity.browser.alwaysAllow",
  "antigravity.command.allowOnce",
  "antigravity.permission.allowOnce",
  "antigravity.agent.allowOnce"
];
var BLOCKED_DYNAMIC_COMMAND_PARTS = [
  "open",
  "show",
  "allowlist",
  "browser",
  "setting",
  "settings",
  "manage",
  "documentation",
  "docs",
  "login",
  "import",
  "toggle",
  "debug",
  "profile",
  "reloadwindow",
  "issue",
  "quicksettings",
  "onboarding",
  "customize",
  "marketplace",
  "sendchat",
  "create",
  "delete",
  "download",
  "upload"
];
var ALLOWED_DYNAMIC_COMMAND_PARTS = [
  "accept",
  "continue",
  "retry",
  "proceed",
  "allowonce",
  "alwaysallow",
  "permission.allow",
  "executecascadeaction",
  "tabjumpaccept",
  "supercompleteaccept",
  "acceptsuggestedaction",
  "terminalcommand.run",
  "terminalcommand.accept",
  "acknowledgement",
  "agentaccept"
];
function isSafeAntigravityDynamicCommand(cmd) {
  const c = (cmd || "").toLowerCase();
  if (!c.startsWith("antigravity."))
    return false;
  if (BLOCKED_DYNAMIC_COMMAND_PARTS.some((part) => c.includes(part)))
    return false;
  if (ALLOWED_DYNAMIC_COMMAND_PARTS.some((part) => c.includes(part)))
    return true;
  if (c.includes("acceptagentstep"))
    return true;
  if (c.includes("submitcodeacknowledgement"))
    return true;
  if (c.includes("run") && (c.includes("terminalcommand") || c.includes("agent") || c.includes("cascade")))
    return true;
  return false;
}
async function refreshAntigravityDiscoveredCommands() {
  const ide = (currentIDE || "").toLowerCase();
  if (ide !== "antigravity") {
    antigravityDiscoveredCommands = [];
    return;
  }
  try {
    const allCommands = await vscode.commands.getCommands(true);
    antigravityDiscoveredCommands = allCommands.filter(isSafeAntigravityDynamicCommand);
    const now = Date.now();
    if (now - lastAntigravityDiscoveryLogTs > 1e4) {
      lastAntigravityDiscoveryLogTs = now;
      log(`[AutoCmd] Discovered antigravity commands: ${antigravityDiscoveredCommands.length}`);
      if (antigravityDiscoveredCommands.length > 0) {
        log(`[AutoCmd] Sample: ${antigravityDiscoveredCommands.slice(0, 12).join(", ")}`);
      }
    }
  } catch (err) {
    log(`[AutoCmd] Failed to discover antigravity commands: ${err.message}`);
  }
}
function getAcceptCommandsForIDE() {
  const ide = (currentIDE || "").toLowerCase();
  if (ide === "cursor")
    return ACCEPT_COMMANDS_CURSOR;
  if (ide === "antigravity")
    return ACCEPT_COMMANDS_ANTIGRAVITY;
  return ACCEPT_COMMANDS_VSCODE;
}
async function executeAcceptCommandsForIDE() {
  const ide = (currentIDE || "").toLowerCase();
  if (ide === "antigravity") {
    return;
  }
  const commands = [.../* @__PURE__ */ new Set([...getAcceptCommandsForIDE(), ...runtimeSafeCommands])];
  if (commands.length === 0)
    return;
  await Promise.allSettled(commands.map((cmd) => vscode.commands.executeCommand(cmd)));
}
async function refreshRuntimeSafeCommands() {
  const ide = (currentIDE || "").toLowerCase();
  if (ide === "antigravity") {
    runtimeSafeCommands = [];
    await refreshAntigravityDiscoveredCommands();
    return;
  }
  try {
    const allCommands = await vscode.commands.getCommands(true);
    runtimeSafeCommands = allCommands.filter((cmd) => {
      const c = (cmd || "").toLowerCase();
      if (ide === "cursor") {
        return c.startsWith("cursorai.") && c.includes("accept");
      }
      return c.startsWith("workbench.action.chat.") && c.includes("accept");
    });
    log(`[AutoCmd] Runtime safe commands: ${runtimeSafeCommands.length}`);
  } catch (err) {
    log(`[AutoCmd] Failed to enumerate runtime commands: ${err.message}`);
  }
}
function log(message) {
  try {
    const timestamp = (/* @__PURE__ */ new Date()).toISOString().split("T")[1].split(".")[0];
    const logLine = `[${timestamp}] ${message}`;
    console.log(logLine);
    if (outputChannel) {
      outputChannel.appendLine(logLine);
    }
  } catch (e) {
    console.error("Logging failed:", e);
  }
}
function detectIDE() {
  const appName = vscode.env.appName || "";
  if (appName.toLowerCase().includes("antigravity"))
    return "Antigravity";
  if (appName.toLowerCase().includes("cursor"))
    return "Cursor";
  return "VS Code";
}
function getExtensionHostKind(context = globalContext) {
  try {
    const ext = context?.extension || vscode.extensions.getExtension("pesosz.antigravity-auto-accept");
    if (!ext)
      return "unknown";
    if (ext.extensionKind === vscode.ExtensionKind.UI)
      return "ui";
    if (ext.extensionKind === vscode.ExtensionKind.Workspace)
      return "workspace";
  } catch (err) {
    log(`[Runtime] Failed to detect extension host kind: ${err.message}`);
  }
  return "unknown";
}
function getExtensionVersion(context = globalContext) {
  try {
    const ext = context?.extension || vscode.extensions.getExtension("pesosz.antigravity-auto-accept");
    return ext?.packageJSON?.version || "unknown";
  } catch (err) {
    log(`[Runtime] Failed to detect extension version: ${err.message}`);
    return "unknown";
  }
}
function logActivationSummary(context = globalContext) {
  const hostKind = getExtensionHostKind(context);
  const remoteName = vscode.env.remoteName || "local";
  const workspaceFolderCount = Array.isArray(vscode.workspace.workspaceFolders) ? vscode.workspace.workspaceFolders.length : 0;
  log(`[Runtime] Version ${getExtensionVersion(context)} host=${hostKind} remote=${remoteName} workspaceFolders=${workspaceFolderCount}`);
}
function getAntigravityLogsRoot() {
  const appData = process.env.APPDATA || "";
  return appData ? path.join(appData, "Antigravity", "logs") : "";
}
function findLatestAntigravityMcpUrlFromLogs() {
  const logsRoot = getAntigravityLogsRoot();
  if (!logsRoot || !fs.existsSync(logsRoot)) {
    return { found: false, url: "", port: 0 };
  }
  let newestLogPath = "";
  let newestMtime = 0;
  const stack = [logsRoot];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch (err) {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!entry.isFile())
        continue;
      if (entry.name !== "Antigravity.log")
        continue;
      if (!full.includes(`${path.sep}google.antigravity${path.sep}`))
        continue;
      try {
        const stat = fs.statSync(full);
        if (stat.mtimeMs > newestMtime) {
          newestMtime = stat.mtimeMs;
          newestLogPath = full;
        }
      } catch (err) {
      }
    }
  }
  if (!newestLogPath) {
    return { found: false, url: "", port: 0 };
  }
  let content = "";
  try {
    content = fs.readFileSync(newestLogPath, "utf8");
  } catch (err) {
    return { found: false, url: "", port: 0 };
  }
  const pattern = /Chrome DevTools MCP URL discovered at (http:\/\/127\.0\.0\.1:(\d+)\/mcp)/gi;
  let match;
  let lastMatch = null;
  while ((match = pattern.exec(content)) !== null) {
    lastMatch = match;
  }
  if (!lastMatch) {
    return { found: false, url: "", port: 0 };
  }
  const url = String(lastMatch[1] || "");
  const port = normalizeCdpPort(lastMatch[2], 0);
  if (!url || !port) {
    return { found: false, url: "", port: 0 };
  }
  return { found: true, url, port };
}
async function isMcpEndpointReachable(mcpUrl) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(mcpUrl);
    } catch (err) {
      resolve(false);
      return;
    }
    const req = http.get({
      hostname: parsed.hostname,
      port: Number(parsed.port || 80),
      path: parsed.pathname || "/mcp",
      timeout: 900,
      headers: {
        Accept: "text/event-stream"
      }
    }, (res) => {
      const ok = res.statusCode === 200 || res.statusCode === 406;
      res.resume();
      resolve(ok);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}
async function detectAntigravityMcpEndpoint() {
  const now = Date.now();
  if (now - lastMcpDiscovery.checkedAt < MCP_DISCOVERY_CACHE_MS) {
    return { ...lastMcpDiscovery };
  }
  const latest = findLatestAntigravityMcpUrlFromLogs();
  if (!latest.found) {
    lastMcpDiscovery = {
      checkedAt: now,
      found: false,
      url: "",
      port: 0,
      reachable: false
    };
    return { ...lastMcpDiscovery };
  }
  const reachable = await isMcpEndpointReachable(latest.url);
  lastMcpDiscovery = {
    checkedAt: now,
    found: true,
    url: latest.url,
    port: latest.port,
    reachable
  };
  log(`[Setup] MCP discovery: url=${latest.url} reachable=${reachable}`);
  return { ...lastMcpDiscovery };
}
function normalizeCdpPort(value, fallback = DEFAULT_CDP_PORT) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  const port = Math.trunc(parsed);
  if (port < 1 || port > 65535) {
    return fallback;
  }
  return port;
}
function readAntigravityDevToolsMarker() {
  const appDataDir = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  const markerPath = path.join(appDataDir, "Antigravity", "DevToolsActivePort");
  if (!fs.existsSync(markerPath)) {
    return { found: false, path: markerPath, port: 0, browserPath: "", ageMs: Number.POSITIVE_INFINITY };
  }
  try {
    const stat = fs.statSync(markerPath);
    const raw = fs.readFileSync(markerPath, "utf8");
    const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const port = normalizeCdpPort(lines[0], 0);
    return {
      found: port > 0,
      path: markerPath,
      port,
      browserPath: lines[1] || "",
      ageMs: Date.now() - stat.mtimeMs
    };
  } catch (err) {
    return { found: false, path: markerPath, port: 0, browserPath: "", ageMs: Number.POSITIVE_INFINITY };
  }
}
function getCdpPortCandidates(preferredPort) {
  const expected = normalizeCdpPort(preferredPort, DEFAULT_CDP_PORT);
  const candidates = /* @__PURE__ */ new Set([expected, 9e3, 9222, 9229]);
  for (let offset = -CDP_SCAN_RANGE; offset <= CDP_SCAN_RANGE; offset++) {
    const port = expected + offset;
    if (port >= 1 && port <= 65535) {
      candidates.add(port);
    }
  }
  return [...candidates].sort((a, b) => a - b);
}
async function detectCdpRuntimeStatus(expectedPort = cdpPort) {
  const expected = normalizeCdpPort(expectedPort, DEFAULT_CDP_PORT);
  const expectedReady = await isCDPPortReady(expected, 900);
  const activePorts = [];
  const candidates = getCdpPortCandidates(expected);
  const isAntigravity = (currentIDE || "").toLowerCase() === "antigravity";
  const antigravityExeInfo = isAntigravity ? resolveEditorExecutable("antigravity") : null;
  const antigravityRunning = process.platform === "win32" && antigravityExeInfo ? isWindowsProcessRunning(antigravityExeInfo) : false;
  const devToolsMarker = isAntigravity ? readAntigravityDevToolsMarker() : null;
  const markerMatchesExpected = !!(devToolsMarker?.found && devToolsMarker.port === expected && devToolsMarker.ageMs <= DEVTOOLS_MARKER_MAX_AGE_MS && antigravityRunning);
  for (const port of candidates) {
    if (port === expected && (expectedReady || markerMatchesExpected)) {
      activePorts.push(port);
      continue;
    }
    const ready = await isCDPPortReady(port, 400);
    if (ready) {
      activePorts.push(port);
    }
  }
  const connected = !!(cdpHandler && cdpHandler.getConnectionCount() > 0);
  const otherActivePorts = activePorts.filter((port) => port !== expected);
  let state = "ok";
  let message = `CDP ready on port ${expected}.`;
  let mcp = null;
  if (!expectedReady && !markerMatchesExpected && otherActivePorts.length > 0) {
    state = "wrong_port";
    message = `CDP is active on ${otherActivePorts.join(", ")} but expected port is ${expected}.`;
  } else if (!expectedReady && !markerMatchesExpected) {
    state = "not_ready";
    message = `CDP is not active on port ${expected}.`;
  } else if ((expectedReady || markerMatchesExpected) && !connected && isAntigravity) {
    state = "connecting";
    message = markerMatchesExpected ? `Antigravity reports DevTools on port ${expected}; waiting for panel target connection.` : `CDP is on port ${expected}, waiting for panel target connection.`;
  }
  if (!expectedReady && !markerMatchesExpected && isAntigravity) {
    const mcpInfo = await detectAntigravityMcpEndpoint();
    if (mcpInfo.found) {
      state = "mcp_only";
      message = mcpInfo.reachable ? `Antigravity MCP endpoint detected on port ${mcpInfo.port}; CDP /json endpoint was not found on ${expected}.` : `Antigravity MCP endpoint was discovered recently (${mcpInfo.url}), but is not reachable now; CDP /json endpoint was not found on ${expected}.`;
      mcp = { url: mcpInfo.url, port: mcpInfo.port, reachable: mcpInfo.reachable };
    }
  }
  return {
    state,
    message,
    expectedPort: expected,
    activePorts,
    connected,
    mcp
  };
}
function markCdpRuntimeStatus(status) {
  cdpRuntimeStatus = status || cdpRuntimeStatus;
}
function maybeNotifyCdpMismatch(status) {
  if (!pauseOnCdpMismatch)
    return;
  if (!isEnabled)
    return;
  if ((currentIDE || "").toLowerCase() !== "antigravity")
    return;
  if (status?.state === "mcp_only")
    return;
  if (!status || status.state !== "wrong_port" && status.state !== "not_ready")
    return;
  const now = Date.now();
  if (now - lastCdpMismatchNotificationTs < CDP_MISMATCH_NOTIFY_COOLDOWN_MS) {
    return;
  }
  lastCdpMismatchNotificationTs = now;
  vscode.window.showWarningMessage(`Auto Accept paused: ${status.message} Open "Antigravity Auto Accept: Open Control Panel" to fix.`);
}
function normalizeExecutablePath(value) {
  return String(value || "").trim();
}
function getExecutablePathConfigKey(ideName) {
  const ide = String(ideName || "").toLowerCase();
  if (ide === "antigravity")
    return ANTIGRAVITY_EXECUTABLE_PATH_KEY;
  if (ide === "cursor")
    return CURSOR_EXECUTABLE_PATH_KEY;
  return "";
}
function getConfiguredExecutablePath(ideName) {
  const key = getExecutablePathConfigKey(ideName);
  if (key === ANTIGRAVITY_EXECUTABLE_PATH_KEY) {
    return antigravityExecutablePath;
  }
  if (key === CURSOR_EXECUTABLE_PATH_KEY) {
    return cursorExecutablePath;
  }
  return "";
}
function setConfiguredExecutablePath(ideName, nextPath) {
  const normalized = normalizeExecutablePath(nextPath);
  const key = getExecutablePathConfigKey(ideName);
  if (key === ANTIGRAVITY_EXECUTABLE_PATH_KEY) {
    antigravityExecutablePath = normalized;
  } else if (key === CURSOR_EXECUTABLE_PATH_KEY) {
    cursorExecutablePath = normalized;
  }
}
function validateConfiguredExecutablePath(exeInfo, candidatePath = "") {
  const configuredPath = normalizeExecutablePath(candidatePath || exeInfo?.configuredPath || getConfiguredExecutablePath(exeInfo?.ide));
  if (!configuredPath) {
    return {
      hasOverride: false,
      valid: true,
      path: "",
      error: ""
    };
  }
  let stat = null;
  try {
    stat = fs.statSync(configuredPath);
  } catch (err) {
    return {
      hasOverride: true,
      valid: false,
      path: configuredPath,
      error: `Configured ${exeInfo?.appName || "IDE"} path does not exist: ${configuredPath}`
    };
  }
  if (process.platform === "win32") {
    if (!stat.isFile() || path.extname(configuredPath).toLowerCase() !== ".exe") {
      return {
        hasOverride: true,
        valid: false,
        path: configuredPath,
        error: `Configured ${exeInfo?.appName || "IDE"} path must point to an existing .exe file: ${configuredPath}`
      };
    }
  } else if (process.platform === "darwin") {
    const isAppBundle = stat.isDirectory() && /\.app$/i.test(configuredPath);
    if (!(stat.isFile() || isAppBundle)) {
      return {
        hasOverride: true,
        valid: false,
        path: configuredPath,
        error: `Configured ${exeInfo?.appName || "IDE"} path must point to an existing app bundle or executable: ${configuredPath}`
      };
    }
  } else if (!stat.isFile()) {
    return {
      hasOverride: true,
      valid: false,
      path: configuredPath,
      error: `Configured ${exeInfo?.appName || "IDE"} path must point to an existing executable file: ${configuredPath}`
    };
  }
  return {
    hasOverride: true,
    valid: true,
    path: configuredPath,
    error: ""
  };
}
function resolveDefaultWindowsExecutable(exeInfo) {
  if (!exeInfo)
    return "";
  const candidates = Array.isArray(exeInfo.exeCandidates) && exeInfo.exeCandidates.length > 0 ? exeInfo.exeCandidates : [exeInfo.exePath];
  for (const exePath of candidates) {
    if (exePath && fs.existsSync(exePath)) {
      return exePath;
    }
  }
  return "";
}
function getExecutablePreferenceState(exeInfo) {
  if (!exeInfo) {
    return {
      configuredPath: "",
      displayPath: "-",
      source: "unavailable",
      hasOverride: false,
      valid: false,
      message: "Executable path controls are not available for this IDE."
    };
  }
  const configured = validateConfiguredExecutablePath(exeInfo);
  if (configured.hasOverride) {
    return {
      configuredPath: configured.path,
      displayPath: configured.path,
      source: "manual",
      hasOverride: true,
      valid: configured.valid,
      message: configured.valid ? `Using manual ${exeInfo.appName} path override.` : configured.error
    };
  }
  if (process.platform === "win32") {
    const detectedPath = resolveDefaultWindowsExecutable(exeInfo);
    return {
      configuredPath: "",
      displayPath: detectedPath || (exeInfo.exeCandidates || []).join("\n"),
      source: "auto",
      hasOverride: false,
      valid: !!detectedPath,
      message: detectedPath ? `Auto-detected ${exeInfo.appName} at ${detectedPath}.` : `${exeInfo.appName} was not found in default locations. Choose the executable path manually.`
    };
  }
  if (process.platform === "darwin") {
    const appName = exeInfo.macAppName || exeInfo.appName || "Antigravity";
    return {
      configuredPath: "",
      displayPath: appName,
      source: "auto",
      hasOverride: false,
      valid: true,
      message: `Auto-launch uses macOS app name "${appName}". Choose a manual app or binary path only if needed.`
    };
  }
  const commandName = exeInfo.linuxCommand || exeInfo.appName || "antigravity";
  return {
    configuredPath: "",
    displayPath: commandName,
    source: "auto",
    hasOverride: false,
    valid: true,
    message: `Auto-launch uses command "${commandName}" from PATH. Choose a manual executable path only if needed.`
  };
}
function escapeSingleQuotedPowerShellString(input) {
  return `'${escapePowerShellSingleQuoted(input)}'`;
}
function resolveEditorExecutable(ideName) {
  const ide = String(ideName || "").toLowerCase();
  if (ide === "antigravity") {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const programFiles = process.env.ProgramFiles || "C:\\Program Files";
    const programFilesX86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    return {
      ide: "antigravity",
      appName: "Antigravity",
      exePath: path.join(localAppData, "Programs", "Antigravity", "Antigravity.exe"),
      exeCandidates: [
        path.join(localAppData, "Programs", "Antigravity", "Antigravity.exe"),
        path.join(localAppData, "Programs", "antigravity", "Antigravity.exe"),
        path.join(programFiles, "Antigravity", "Antigravity.exe"),
        path.join(programFilesX86, "Antigravity", "Antigravity.exe")
      ],
      configuredPath: getConfiguredExecutablePath("antigravity"),
      configKey: ANTIGRAVITY_EXECUTABLE_PATH_KEY,
      processName: "Antigravity.exe",
      macAppName: "Antigravity",
      linuxCommand: "antigravity"
    };
  }
  if (ide === "cursor") {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const programFiles = process.env.ProgramFiles || "C:\\Program Files";
    const programFilesX86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    return {
      ide: "cursor",
      appName: "Cursor",
      exePath: path.join(localAppData, "Programs", "cursor", "Cursor.exe"),
      exeCandidates: [
        path.join(localAppData, "Programs", "cursor", "Cursor.exe"),
        path.join(localAppData, "Programs", "Cursor", "Cursor.exe"),
        path.join(programFiles, "Cursor", "Cursor.exe"),
        path.join(programFilesX86, "Cursor", "Cursor.exe")
      ],
      configuredPath: getConfiguredExecutablePath("cursor"),
      configKey: CURSOR_EXECUTABLE_PATH_KEY,
      processName: "Cursor.exe",
      macAppName: "Cursor",
      linuxCommand: "cursor"
    };
  }
  return null;
}
function getDesktopDir() {
  const profileDesktop = path.join(os.homedir(), "Desktop");
  if (fs.existsSync(profileDesktop)) {
    return profileDesktop;
  }
  return process.env.USERPROFILE ? path.join(process.env.USERPROFILE, "Desktop") : profileDesktop;
}
function escapePowerShellSingleQuoted(input) {
  return String(input || "").replace(/'/g, "''");
}
function quoteShArg(arg) {
  return `'${String(arg ?? "").replace(/'/g, "'\\''")}'`;
}
function quoteCmdArg(arg) {
  const text = String(arg ?? "");
  if (text.length === 0) {
    return '""';
  }
  if (/[\s"&()^<>|]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}
function buildWindowsArgumentString(args = []) {
  const normalizedArgs = Array.isArray(args) ? args.map((arg) => String(arg ?? "")).filter((arg) => arg.trim().length > 0) : [];
  return normalizedArgs.map(quoteCmdArg).join(" ");
}
function formatSpawnSyncError(result, fallbackMessage) {
  if (!result)
    return fallbackMessage;
  if (result.error?.message) {
    return `${fallbackMessage}: ${result.error.message}`;
  }
  const stderr = result.stderr ? result.stderr.toString().trim() : "";
  const stdout = result.stdout ? result.stdout.toString().trim() : "";
  const detail = stderr || stdout;
  return detail ? `${fallbackMessage}: ${detail}` : fallbackMessage;
}
function getWindowsCommandLineByPid(pid) {
  const pidValue = Number(pid);
  if (!Number.isFinite(pidValue) || pidValue <= 0) {
    return "";
  }
  const psScript = [
    `$proc = Get-CimInstance Win32_Process -Filter "ProcessId=${Math.trunc(pidValue)}" |`,
    " Select-Object -ExpandProperty CommandLine;",
    "if ($proc) { Write-Output $proc }"
  ].join("");
  const result = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", psScript], {
    windowsHide: true
  });
  if (result.status !== 0) {
    return "";
  }
  return result.stdout ? result.stdout.toString().trim() : "";
}
function getWindowsMainProcessCommandLine(exeInfo) {
  if (process.platform !== "win32" || !exeInfo?.processName) {
    return "";
  }
  const hintedPid = Number(process.env.VSCODE_PID || 0);
  const byPid = getWindowsCommandLineByPid(hintedPid);
  if (byPid && byPid.includes(".exe")) {
    return byPid;
  }
  const procName = escapePowerShellSingleQuoted(exeInfo.processName);
  const psScript = [
    `$proc = Get-CimInstance Win32_Process -Filter "Name='${procName}'" |`,
    " Where-Object {",
    "   $_.CommandLine -and",
    "   $_.CommandLine -notmatch '--type=' -and",
    "   $_.CommandLine -notmatch '--node-ipc' -and",
    "   $_.CommandLine -notmatch 'resources\\\\app\\\\extensions\\\\'",
    " } |",
    " Sort-Object CreationDate -Descending |",
    " Select-Object -First 1 -ExpandProperty CommandLine;",
    "if ($proc) { Write-Output $proc }"
  ].join("");
  const result = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", psScript], {
    windowsHide: true
  });
  if (result.status !== 0) {
    return "";
  }
  return result.stdout ? result.stdout.toString().trim() : "";
}
function extractCliOptionValue(commandLine, optionName) {
  if (!commandLine || !optionName) {
    return "";
  }
  const escaped = optionName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const eqPattern = new RegExp(`${escaped}=("([^"]+)"|'([^']+)'|([^\\s]+))`, "i");
  const spacedPattern = new RegExp(`${escaped}\\s+("([^"]+)"|'([^']+)'|([^\\s]+))`, "i");
  const eqMatch = commandLine.match(eqPattern);
  if (eqMatch) {
    return eqMatch[2] || eqMatch[3] || eqMatch[4] || "";
  }
  const spacedMatch = commandLine.match(spacedPattern);
  if (spacedMatch) {
    return spacedMatch[2] || spacedMatch[3] || spacedMatch[4] || "";
  }
  return "";
}
function hasCliFlag(commandLine, optionName) {
  if (!commandLine || !optionName) {
    return false;
  }
  const escaped = optionName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const flagPattern = new RegExp(`(?:^|\\s)${escaped}(?=\\s|$)`, "i");
  return flagPattern.test(commandLine);
}
function getWindowsRelaunchArgs(exeInfo) {
  const commandLine = getWindowsMainProcessCommandLine(exeInfo);
  if (!commandLine) {
    return [];
  }
  const args = [];
  const valueOptions = [
    "--user-data-dir",
    "--extensions-dir",
    "--profile",
    "--folder-uri",
    "--file-uri",
    "--remote",
    "--workspace"
  ];
  const flagOptions = [
    "--new-window",
    "--reuse-window"
  ];
  for (const optionName of valueOptions) {
    const optionValue = extractCliOptionValue(commandLine, optionName);
    if (optionValue) {
      args.push(optionName, optionValue);
    }
  }
  for (const flagName of flagOptions) {
    if (hasCliFlag(commandLine, flagName)) {
      args.push(flagName);
    }
  }
  return args;
}
function resolveExistingWindowsExecutable(exeInfo) {
  if (!exeInfo)
    return "";
  const configured = validateConfiguredExecutablePath(exeInfo);
  if (configured.hasOverride) {
    return configured.valid ? configured.path : "";
  }
  return resolveDefaultWindowsExecutable(exeInfo);
}
function isWindowsProcessRunning(exeInfo) {
  if (process.platform !== "win32" || !exeInfo?.processName) {
    return false;
  }
  const result = spawnSync("tasklist", ["/FI", `IMAGENAME eq ${exeInfo.processName}`, "/FO", "CSV", "/NH"], {
    windowsHide: true
  });
  if (result.status !== 0 || result.error) {
    return false;
  }
  const output = result.stdout ? result.stdout.toString().toLowerCase() : "";
  return output.includes(exeInfo.processName.toLowerCase());
}
async function isCDPPortReady(port = cdpPort, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const req = http.get({
      hostname: "127.0.0.1",
      port,
      path: "/json/version",
      timeout: timeoutMs
    }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}
function buildManualLaunchCommand(port = cdpPort) {
  const expectedPort = normalizeCdpPort(port, cdpPort);
  const ide = (currentIDE || "").toLowerCase();
  const exeInfo = resolveEditorExecutable(currentIDE);
  const configured = validateConfiguredExecutablePath(exeInfo);
  if (configured.hasOverride && !configured.valid) {
    return configured.error;
  }
  if (process.platform === "win32") {
    if (configured.valid && configured.path) {
      return `Start-Process ${escapeSingleQuotedPowerShellString(configured.path)} -ArgumentList '--remote-debugging-port=${expectedPort}'`;
    }
    return ide === "antigravity" ? `$exeCandidates = @("$env:LOCALAPPDATA\\Programs\\Antigravity\\Antigravity.exe", "$env:ProgramFiles\\Antigravity\\Antigravity.exe", "$env:ProgramFiles(x86)\\Antigravity\\Antigravity.exe"); $exe = $exeCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1; if (-not $exe) { Write-Host 'Antigravity executable not found'; exit 1 }; Start-Process $exe -ArgumentList '--remote-debugging-port=${expectedPort}'` : `$exeCandidates = @("$env:LOCALAPPDATA\\Programs\\cursor\\Cursor.exe", "$env:ProgramFiles\\Cursor\\Cursor.exe", "$env:ProgramFiles(x86)\\Cursor\\Cursor.exe"); $exe = $exeCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1; if (-not $exe) { Write-Host 'Cursor executable not found'; exit 1 }; Start-Process $exe -ArgumentList '--remote-debugging-port=${expectedPort}'`;
  }
  if (process.platform === "darwin") {
    if (configured.valid && configured.path) {
      if (/\.app$/i.test(configured.path)) {
        return `open -n ${quoteShArg(configured.path)} --args --remote-debugging-port=${expectedPort}`;
      }
      return `${quoteShArg(configured.path)} --remote-debugging-port=${expectedPort}`;
    }
    return ide === "antigravity" ? `open -n -a Antigravity --args --remote-debugging-port=${expectedPort}` : `open -n -a Cursor --args --remote-debugging-port=${expectedPort}`;
  }
  if (configured.valid && configured.path) {
    return `${quoteShArg(configured.path)} --remote-debugging-port=${expectedPort} >/dev/null 2>&1 &`;
  }
  return ide === "antigravity" ? `antigravity --remote-debugging-port=${expectedPort} >/dev/null 2>&1 &` : `cursor --remote-debugging-port=${expectedPort} >/dev/null 2>&1 &`;
}
function getLauncherFileExtension() {
  if (process.platform === "win32")
    return "lnk";
  if (process.platform === "darwin")
    return "command";
  return "sh";
}
function getLauncherSaveFilters() {
  if (process.platform === "win32")
    return { "Windows Shortcut": ["lnk"] };
  if (process.platform === "darwin")
    return { "Command File": ["command"] };
  return { "Shell Script": ["sh"] };
}
function sanitizeLauncherBaseName(input) {
  return String(input || "IDE").replace(/[\\/:*?"<>|]/g, "").trim() || "IDE";
}
function getDefaultLauncherFileName(exeInfo, port = cdpPort) {
  const safeName = sanitizeLauncherBaseName(exeInfo?.appName || currentIDE || "IDE");
  const ext = getLauncherFileExtension();
  if (process.platform === "linux") {
    return `start-${safeName.toLowerCase().replace(/\s+/g, "-")}-cdp-${port}.${ext}`;
  }
  return `Start ${safeName} (CDP ${port}).${ext}`;
}
function buildPortableLauncherScript(exeInfo, port = cdpPort) {
  const expectedPort = normalizeCdpPort(port, cdpPort);
  const configured = validateConfiguredExecutablePath(exeInfo);
  if (process.platform === "win32") {
    return "";
  }
  if (process.platform === "darwin") {
    if (configured.hasOverride && !configured.valid) {
      return "";
    }
    if (configured.valid && configured.path) {
      if (/\.app$/i.test(configured.path)) {
        return [
          "#!/bin/sh",
          "set -eu",
          `open -n ${quoteShArg(configured.path)} --args --remote-debugging-port=${expectedPort} "$@"`
        ].join("\n") + "\n";
      }
      return [
        "#!/bin/sh",
        "set -eu",
        `nohup ${quoteShArg(configured.path)} --remote-debugging-port=${expectedPort} "$@" >/dev/null 2>&1 &`
      ].join("\n") + "\n";
    }
    const appName = exeInfo?.macAppName || exeInfo?.appName || "Antigravity";
    return [
      "#!/bin/sh",
      "set -eu",
      `open -n -a ${quoteShArg(appName)} --args --remote-debugging-port=${expectedPort} "$@"`
    ].join("\n") + "\n";
  }
  if (configured.hasOverride && !configured.valid) {
    return "";
  }
  if (configured.valid && configured.path) {
    return [
      "#!/usr/bin/env sh",
      "set -eu",
      `nohup ${quoteShArg(configured.path)} --remote-debugging-port=${expectedPort} "$@" >/dev/null 2>&1 &`
    ].join("\n") + "\n";
  }
  const commandName = exeInfo?.linuxCommand || ((currentIDE || "").toLowerCase() === "cursor" ? "cursor" : "antigravity");
  return [
    "#!/usr/bin/env sh",
    "set -eu",
    `if ! command -v ${quoteShArg(commandName)} >/dev/null 2>&1; then`,
    `  echo "Command '${commandName}' not found in PATH." >&2`,
    "  exit 1",
    "fi",
    `nohup ${quoteShArg(commandName)} --remote-debugging-port=${expectedPort} "$@" >/dev/null 2>&1 &`
  ].join("\n") + "\n";
}
function findWindowsShortcutTemplateCandidates(exeInfo, port = cdpPort) {
  const appName = String(exeInfo?.appName || currentIDE || "IDE").trim();
  const normalizedPort = normalizeCdpPort(port, cdpPort);
  const desktopDir = getDesktopDir();
  const candidates = [
    path.join(desktopDir, `${appName} (CDP).lnk`),
    path.join(desktopDir, `${appName} (CDP ${normalizedPort}).lnk`),
    path.join(desktopDir, `Start ${appName} (CDP ${normalizedPort}).lnk`),
    path.join(desktopDir, `Start ${appName} (CDP).lnk`)
  ];
  return [...new Set(candidates.filter(Boolean))];
}
function readWindowsShortcutDetails(shortcutPath) {
  if (!shortcutPath || !fs.existsSync(shortcutPath)) {
    return null;
  }
  const shortcutEsc = escapePowerShellSingleQuoted(shortcutPath);
  const psScript = [
    "$WScriptShell = New-Object -ComObject WScript.Shell",
    `$Shortcut = $WScriptShell.CreateShortcut('${shortcutEsc}')`,
    "$result = [PSCustomObject]@{",
    "  TargetPath = $Shortcut.TargetPath",
    "  Arguments = $Shortcut.Arguments",
    "  WorkingDirectory = $Shortcut.WorkingDirectory",
    "  IconLocation = $Shortcut.IconLocation",
    "}",
    "$result | ConvertTo-Json -Compress"
  ].join(";");
  const result = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", psScript], {
    windowsHide: true
  });
  if (result.status !== 0 || result.error) {
    return null;
  }
  const stdout = result.stdout ? result.stdout.toString().trim() : "";
  if (!stdout) {
    return null;
  }
  try {
    return JSON.parse(stdout);
  } catch (err) {
    return null;
  }
}
function findExistingWindowsShortcutTemplate(exeInfo, port = cdpPort) {
  const normalizedPort = normalizeCdpPort(port, cdpPort);
  const directArg = `--remote-debugging-port=${normalizedPort}`;
  for (const candidate of findWindowsShortcutTemplateCandidates(exeInfo, normalizedPort)) {
    const details = readWindowsShortcutDetails(candidate);
    if (!details) {
      continue;
    }
    if (details.TargetPath && fs.existsSync(details.TargetPath) && String(details.Arguments || "").includes(directArg)) {
      return {
        path: candidate,
        details
      };
    }
  }
  return null;
}
function createWindowsLauncherShortcut(shortcutPath, exeInfo, port = cdpPort, relaunchArgs = []) {
  const expectedPort = normalizeCdpPort(port, cdpPort);
  const template = findExistingWindowsShortcutTemplate(exeInfo, expectedPort);
  const configured = validateConfiguredExecutablePath(exeInfo);
  const extraArgs = Array.isArray(relaunchArgs) ? relaunchArgs.map((arg) => String(arg ?? "")).filter((arg) => arg.trim().length > 0) : [];
  const argumentString = buildWindowsArgumentString([`--remote-debugging-port=${expectedPort}`, ...extraArgs]);
  const canReuseTemplate = !!(template?.path && extraArgs.length === 0 && path.resolve(template.path) !== path.resolve(shortcutPath) && (!configured.hasOverride || configured.valid && template?.details?.TargetPath && path.resolve(template.details.TargetPath) === path.resolve(configured.path)));
  if (canReuseTemplate) {
    fs.copyFileSync(template.path, shortcutPath);
    if (fs.existsSync(shortcutPath)) {
      return {
        path: shortcutPath,
        targetPath: template.details?.TargetPath || "",
        arguments: template.details?.Arguments || argumentString,
        copiedFrom: template.path
      };
    }
  }
  const resolvedExePath = configured.valid && configured.path ? configured.path : template?.details?.TargetPath || resolveExistingWindowsExecutable(exeInfo);
  if (!resolvedExePath) {
    if (configured.hasOverride && !configured.valid) {
      throw new Error(configured.error);
    }
    const candidates = Array.isArray(exeInfo?.exeCandidates) && exeInfo.exeCandidates.length > 0 ? exeInfo.exeCandidates.filter(Boolean) : [exeInfo?.exePath].filter(Boolean);
    throw new Error(
      `Could not find ${exeInfo?.appName || "IDE"} executable. Checked: ${candidates.join(", ")}`
    );
  }
  const shortcutEsc = escapePowerShellSingleQuoted(shortcutPath);
  const targetEsc = escapePowerShellSingleQuoted(resolvedExePath);
  const workingDirectory = template?.details?.WorkingDirectory || path.dirname(resolvedExePath);
  const iconLocation = template?.details?.IconLocation || `${resolvedExePath},0`;
  const workDirEsc = escapePowerShellSingleQuoted(workingDirectory);
  const iconEsc = escapePowerShellSingleQuoted(iconLocation);
  const argsEsc = escapePowerShellSingleQuoted(argumentString);
  const psScript = [
    "$WScriptShell = New-Object -ComObject WScript.Shell",
    `$Shortcut = $WScriptShell.CreateShortcut('${shortcutEsc}')`,
    `$Shortcut.TargetPath = '${targetEsc}'`,
    `$Shortcut.Arguments = '${argsEsc}'`,
    `$Shortcut.WorkingDirectory = '${workDirEsc}'`,
    `$Shortcut.IconLocation = '${iconEsc}'`,
    "$Shortcut.Save()"
  ].join(";");
  const result = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", psScript], {
    windowsHide: true
  });
  if (result.status !== 0 || result.error) {
    throw new Error(formatSpawnSyncError(result, `Failed to create shortcut ${shortcutPath}`));
  }
  if (!fs.existsSync(shortcutPath)) {
    throw new Error(`Shortcut file was not created: ${shortcutPath}`);
  }
  return {
    path: shortcutPath,
    targetPath: resolvedExePath,
    arguments: argumentString
  };
}
async function chooseExecutablePathForCurrentIDE() {
  const exeInfo = resolveEditorExecutable(currentIDE);
  if (!exeInfo) {
    return { ok: false, error: `Executable path override is not available for ${currentIDE}.` };
  }
  const configuredPath = normalizeExecutablePath(getConfiguredExecutablePath(exeInfo.ide));
  const defaultFsPath = configuredPath || (process.platform === "win32" ? exeInfo.exePath : os.homedir());
  const canSelectFolders = process.platform === "darwin";
  const filters = process.platform === "win32" ? { Executable: ["exe"] } : void 0;
  const uris = await vscode.window.showOpenDialog({
    canSelectMany: false,
    canSelectFiles: true,
    canSelectFolders,
    openLabel: "Use This Path",
    title: `Select ${exeInfo.appName} ${process.platform === "darwin" ? "app or executable" : "executable"}`,
    defaultUri: vscode.Uri.file(defaultFsPath),
    filters
  });
  if (!uris || uris.length === 0) {
    return { ok: false, canceled: true };
  }
  const selectedPath = uris[0].fsPath;
  const validation = validateConfiguredExecutablePath(exeInfo, selectedPath);
  if (!validation.valid) {
    return { ok: false, error: validation.error };
  }
  await vscode.workspace.getConfiguration("autoAcceptFree").update(exeInfo.configKey, selectedPath, vscode.ConfigurationTarget.Global);
  setConfiguredExecutablePath(exeInfo.ide, selectedPath);
  return {
    ok: true,
    path: selectedPath,
    appName: exeInfo.appName
  };
}
async function clearExecutablePathForCurrentIDE() {
  const exeInfo = resolveEditorExecutable(currentIDE);
  if (!exeInfo) {
    return { ok: false, error: `Executable path override is not available for ${currentIDE}.` };
  }
  await vscode.workspace.getConfiguration("autoAcceptFree").update(exeInfo.configKey, "", vscode.ConfigurationTarget.Global);
  setConfiguredExecutablePath(exeInfo.ide, "");
  return {
    ok: true,
    appName: exeInfo.appName
  };
}
function buildLauncherManualSteps(savedPath, port = cdpPort) {
  if (!savedPath) {
    return "No launcher saved yet.";
  }
  const expectedPort = normalizeCdpPort(port, cdpPort);
  const folderPath = path.dirname(savedPath);
  const fileName = path.basename(savedPath);
  if (process.platform === "win32") {
    return [
      `1. Open File Explorer and go to: ${folderPath}`,
      `2. Double-click: ${fileName}`,
      `3. Always launch the IDE through this file when you want CDP port ${expectedPort}.`,
      "4. Optional: create a shortcut/pin from this file for easier access."
    ].join("\n");
  }
  if (process.platform === "darwin") {
    return [
      `1. Open Finder and go to: ${folderPath}`,
      `2. Run: ${fileName}`,
      "3. First run may require Right click -> Open -> Open (macOS Gatekeeper).",
      `4. Always launch the IDE with this file when you want CDP port ${expectedPort}.`
    ].join("\n");
  }
  return [
    `1. Open a terminal in: ${folderPath}`,
    `2. Run: "${savedPath}"`,
    '3. If needed, make sure it is executable: chmod +x "<saved launcher path>".',
    `4. Always launch the IDE with this file when you want CDP port ${expectedPort}.`
  ].join("\n");
}
async function saveLauncherForPort(port = cdpPort) {
  const expectedPort = normalizeCdpPort(port, cdpPort);
  const exeInfo = resolveEditorExecutable(currentIDE);
  if (!exeInfo) {
    return { ok: false, error: `Launcher creation is not available for ${currentIDE}.` };
  }
  const configured = validateConfiguredExecutablePath(exeInfo);
  if (configured.hasOverride && !configured.valid) {
    return { ok: false, error: configured.error };
  }
  const ext = getLauncherFileExtension();
  const defaultName = getDefaultLauncherFileName(exeInfo, expectedPort);
  const preferredTarget = savedLauncherPath && path.extname(savedLauncherPath).toLowerCase() === `.${ext}` ? savedLauncherPath : path.join(os.homedir(), defaultName);
  const saveUri = await vscode.window.showSaveDialog({
    saveLabel: "Save IDE Launcher",
    defaultUri: vscode.Uri.file(preferredTarget),
    filters: getLauncherSaveFilters()
  });
  if (!saveUri) {
    return { ok: false, canceled: true };
  }
  const targetPath = saveUri.fsPath;
  try {
    if (process.platform === "win32") {
      const relaunchArgs = getWindowsRelaunchArgs(exeInfo);
      createWindowsLauncherShortcut(targetPath, exeInfo, expectedPort, relaunchArgs);
    } else {
      const launcherScript = buildPortableLauncherScript(exeInfo, expectedPort);
      if (!launcherScript) {
        return { ok: false, error: "Failed to build launcher script content." };
      }
      fs.writeFileSync(targetPath, launcherScript, "utf8");
      fs.chmodSync(targetPath, 493);
    }
  } catch (err) {
    return { ok: false, error: `Failed to save launcher: ${err.message}` };
  }
  savedLauncherPath = targetPath;
  savedLauncherPort = expectedPort;
  if (globalContext) {
    await globalContext.globalState.update(SAVED_LAUNCHER_PATH_KEY, savedLauncherPath);
    await globalContext.globalState.update(SAVED_LAUNCHER_PORT_KEY, savedLauncherPort);
  }
  const instructions = buildLauncherManualSteps(savedLauncherPath, savedLauncherPort);
  return {
    ok: true,
    path: savedLauncherPath,
    port: savedLauncherPort,
    instructions
  };
}
function getControlPanelHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style>
    :root {
      --bg: #0f1217;
      --panel: #151b23;
      --panel-2: #1c2430;
      --txt: #e6edf3;
      --muted: #9aa7b5;
      --accent: #2f81f7;
      --ok: #2ea043;
      --warn: #d29922;
      --bad: #f85149;
    }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 16px; font-family: "Segoe UI", system-ui, sans-serif; background: radial-gradient(1200px 500px at -20% -20%, #223146 0%, var(--bg) 48%); color: var(--txt); }
    .wrap { max-width: 960px; margin: 0 auto; display: grid; gap: 12px; }
    .card { background: linear-gradient(165deg, var(--panel), var(--panel-2)); border: 1px solid #2b3342; border-radius: 12px; padding: 12px; }
    .head { display: flex; gap: 10px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
    h1 { margin: 0; font-size: 18px; font-weight: 650; letter-spacing: 0.2px; }
    .muted { color: var(--muted); font-size: 12px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 8px; }
    .stat { border: 1px solid #2b3342; border-radius: 10px; padding: 10px; background: #10161f; }
    .k { color: var(--muted); font-size: 11px; text-transform: uppercase; letter-spacing: 0.6px; }
    .v { margin-top: 4px; font-size: 13px; word-break: break-word; }
    .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: end; }
    label { font-size: 12px; color: var(--muted); display: grid; gap: 6px; }
    input[type="number"] { width: 140px; padding: 8px; background: #0f141c; border: 1px solid #2b3342; border-radius: 8px; color: var(--txt); }
    .toggle { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted); }
    button { border: 0; border-radius: 8px; padding: 8px 10px; color: #fff; background: #2a3342; cursor: pointer; }
    button.primary { background: var(--accent); }
    button.good { background: #1f6b37; }
    button.warn { background: #8a6517; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    .status { padding: 8px 10px; border-radius: 8px; font-size: 12px; border: 1px solid #2b3342; background: #111820; }
    .ok { color: #a7f3b6; border-color: #1f6b37; }
    .warnc { color: #fcd58f; border-color: #8a6517; }
    .bad { color: #ffb2ab; border-color: #8c2f2b; }
    pre { margin: 0; white-space: pre-wrap; font-size: 11px; color: #b8c5d3; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <div class="head">
        <h1>Antigravity Auto Accept Control Panel</h1>
        <button id="refresh">Refresh</button>
      </div>
      <div class="muted">Choose CDP port, save a launcher file anywhere on your machine, and follow the exact open steps.</div>
    </div>

    <div class="card">
      <div id="status" class="status">Loading...</div>
      <div class="grid" style="margin-top:10px;">
        <div class="stat"><div class="k">Version</div><div id="extensionVersion" class="v">-</div></div>
        <div class="stat"><div class="k">IDE</div><div id="ide" class="v">-</div></div>
        <div class="stat"><div class="k">Platform</div><div id="platform" class="v">-</div></div>
        <div class="stat"><div class="k">Remote Context</div><div id="remote" class="v">-</div></div>
        <div class="stat"><div class="k">Extension Host</div><div id="hostKind" class="v">-</div></div>
        <div class="stat"><div class="k">Expected CDP Port</div><div id="portValue" class="v">-</div></div>
        <div class="stat"><div class="k">Active CDP Ports</div><div id="ports" class="v">-</div></div>
        <div class="stat"><div class="k">CDP Connections</div><div id="connections" class="v">-</div></div>
      </div>
    </div>

    <div class="card">
      <div class="k">Support Guidance</div>
      <div id="guidanceLabel" class="v" style="margin-top:8px;">-</div>
      <div id="guidanceText" class="muted" style="margin-top:8px;">-</div>
      <div class="muted" style="margin-top:6px;">Last refresh: <span id="lastRefreshed">-</span></div>
    </div>

    <div class="card">
      <div class="k">Support Health</div>
      <div class="grid" style="margin-top:10px;">
        <div class="stat"><div class="k">Launcher Saved</div><div id="healthLauncherSaved" class="v">NO</div></div>
        <div class="stat"><div class="k">Expected Port Active</div><div id="healthExpectedPortActive" class="v">NO</div></div>
        <div class="stat"><div class="k">CDP Connected</div><div id="healthCdpConnected" class="v">NO</div></div>
        <div class="stat"><div class="k">Executable Path Valid</div><div id="healthExecutablePathValid" class="v">NO</div></div>
        <div class="stat"><div class="k">Background Ready</div><div id="healthBackgroundReady" class="v">NO</div></div>
      </div>
    </div>

    <div class="card">
      <div class="row">
        <label>CDP Port
          <input id="portInput" type="number" min="1" max="65535" step="1" />
        </label>
        <button class="primary" id="savePort">Save Port</button>
        <button class="good" id="saveLauncher">Save IDE Launcher...</button>
      </div>
      <div class="row" style="margin-top:8px;">
        <label class="toggle"><input id="pauseOnMismatch" type="checkbox" /> Pause when CDP port mismatch is detected</label>
      </div>
    </div>

    <div class="card">
      <div class="k">Executable Path Override</div>
      <pre id="executablePath">-</pre>
      <div class="muted" id="executablePathMeta" style="margin-top:6px;">Auto-detect status: -</div>
      <div class="row" style="margin-top:10px;">
        <button id="chooseExecutable">Choose IDE Path...</button>
        <button class="warn" id="clearExecutable">Clear Manual Path</button>
      </div>
    </div>

    <div class="card">
      <div class="row">
        <button class="primary" id="toggleAuto">Toggle Auto Accept</button>
        <button id="toggleBg">Toggle Background Mode</button>
        <button id="copyDiagnostics">Copy Diagnostics</button>
        <button id="openOutputLog">Open Output Log</button>
      </div>
      <div class="row" style="margin-top:8px;">
        <button id="copySupportBundle">Copy Full Support Bundle</button>
      </div>
      <div class="muted" style="margin-top:8px;">Auto Accept: <span id="enabled">-</span> | Background: <span id="background">-</span></div>
    </div>

    <div class="card">
      <div class="k">Saved Launcher Path</div>
      <pre id="savedLauncherPath">-</pre>
      <div class="muted" id="savedLauncherPort" style="margin-top:6px;">Launcher port: -</div>
      <div class="k" style="margin-top:10px;">How To Open It</div>
      <div class="row" style="margin-top:8px;">
        <button id="copyLauncherSteps">Copy Launcher Steps</button>
      </div>
      <pre id="launcherSteps">Save a launcher first to get platform-specific steps.</pre>
    </div>

    <div class="card">
      <div class="k">Manual Command (Alternative)</div>
      <div class="row" style="margin-top:8px;">
        <button id="copyManualCommand">Copy Manual Command</button>
      </div>
      <pre id="manualCmd">-</pre>
    </div>

    <div class="card">
      <div class="k">Recent Activity</div>
      <div class="grid" style="margin-top:10px;">
        <div class="stat"><div class="k">Last Action</div><div id="lastActionLabel" class="v">-</div></div>
        <div class="stat"><div class="k">Approvals</div><div id="activityClicks" class="v">0</div></div>
        <div class="stat"><div class="k">Permissions</div><div id="activityPermissions" class="v">0</div></div>
        <div class="stat"><div class="k">Terminal</div><div id="activityTerminal" class="v">0</div></div>
        <div class="stat"><div class="k">File Edits</div><div id="activityFiles" class="v">0</div></div>
        <div class="stat"><div class="k">Blocked</div><div id="activityBlocked" class="v">0</div></div>
      </div>
    </div>
  </div>

  <script>
    const vscode = acquireVsCodeApi();
    const byId = (id) => document.getElementById(id);
    let renderedPortValue = '';
    let portInputDirty = false;

    function post(type, payload = {}) {
      vscode.postMessage({ type, ...payload });
    }

    function parsePortInputValue() {
      return Number(String(byId('portInput').value || '').trim());
    }

    function refreshPortDraftState() {
      portInputDirty = String(byId('portInput').value || '') !== renderedPortValue;
    }

    function setStatus(text, kind) {
      const el = byId('status');
      el.textContent = text;
      el.className = 'status ' + (kind || '');
    }

    function render(state) {
      byId('extensionVersion').textContent = state.extensionVersion || '-';
      byId('ide').textContent = state.ide || '-';
      byId('platform').textContent = state.platform || '-';
      byId('remote').textContent = state.remoteName || 'local';
      byId('hostKind').textContent = state.extensionHostKind || 'unknown';
      byId('portValue').textContent = String(state.cdpPort || '-');
      byId('ports').textContent = (state.cdpStatus?.activePorts || []).length ? state.cdpStatus.activePorts.join(', ') : 'none';
      byId('connections').textContent = String(state.connectionCount || 0);
      byId('guidanceLabel').textContent = state.guidance?.label || '-';
      byId('guidanceText').textContent = state.guidance?.message || '-';
      byId('lastRefreshed').textContent = state.lastRefreshedAt || '-';
      byId('healthLauncherSaved').textContent = state.supportHealth?.launcherSaved ? 'YES' : 'NO';
      byId('healthExpectedPortActive').textContent = state.supportHealth?.expectedPortActive ? 'YES' : 'NO';
      byId('healthCdpConnected').textContent = state.supportHealth?.cdpConnected ? 'YES' : 'NO';
      byId('healthExecutablePathValid').textContent = state.supportHealth?.executablePathValid ? 'YES' : 'NO';
      byId('healthBackgroundReady').textContent = state.supportHealth?.backgroundReady ? 'YES' : 'NO';
      byId('enabled').textContent = state.isEnabled ? 'ON' : 'OFF';
      byId('background').textContent = state.backgroundModeEnabled ? 'ON' : 'OFF';
      byId('manualCmd').textContent = state.manualLaunchCommand || '-';
      byId('savedLauncherPath').textContent = state.savedLauncherPath || '-';
      byId('savedLauncherPort').textContent = state.savedLauncherPath ? ('Launcher port: ' + String(state.savedLauncherPort || '-')) : 'Launcher port: -';
      byId('launcherSteps').textContent = state.launcherSteps || 'Save a launcher first to get platform-specific steps.';
      byId('lastActionLabel').textContent = state.activityStats?.lastActionLabel || '-';
      byId('activityClicks').textContent = String(state.activityStats?.clicks || 0);
      byId('activityPermissions').textContent = String(state.activityStats?.permissions || 0);
      byId('activityTerminal').textContent = String(state.activityStats?.terminalCommands || 0);
      byId('activityFiles').textContent = String(state.activityStats?.fileEdits || 0);
      byId('activityBlocked').textContent = String(state.activityStats?.blocked || 0);
      renderedPortValue = String(state.cdpPort || '');
      // Keep the user's in-progress draft while the panel auto-refreshes in the background.
      if (!portInputDirty) {
        byId('portInput').value = renderedPortValue;
      }
      byId('pauseOnMismatch').checked = !!state.pauseOnCdpMismatch;
      byId('executablePath').textContent = state.executablePath || '-';
      byId('executablePathMeta').textContent = (state.executablePathSource ? ('Source: ' + state.executablePathSource + ' | ') : '') + (state.executablePathMessage || '-');
      byId('clearExecutable').disabled = !state.hasExecutableOverride;

      const s = state.cdpStatus || {};
      const draftPort = parsePortInputValue();
      const invalidDraftPort = !Number.isInteger(draftPort) || draftPort < 1 || draftPort > 65535;
      byId('savePort').disabled = invalidDraftPort;
      byId('saveLauncher').disabled = invalidDraftPort || !!(state.hasExecutableOverride && !state.executablePathValid);
      if (s.state === 'ok') setStatus(s.message || 'CDP is ready.', 'ok');
      else if (s.state === 'connecting') setStatus(s.message || 'CDP is starting.', 'warnc');
      else if (s.state === 'mcp_only') setStatus(s.message || 'MCP mode detected; fixed CDP launcher is not available.', 'warnc');
      else if (s.state === 'wrong_port') setStatus(s.message || 'Wrong CDP port.', 'bad');
      else setStatus(s.message || 'CDP is not ready.', 'warnc');
    }

    window.addEventListener('message', (event) => {
      const msg = event.data || {};
      if (msg.type === 'state') {
        render(msg.state || {});
      }
    });

    byId('refresh').addEventListener('click', () => post('refresh'));
    byId('portInput').addEventListener('input', () => refreshPortDraftState());
    byId('portInput').addEventListener('blur', () => refreshPortDraftState());
    byId('savePort').addEventListener('click', () => {
      const port = parsePortInputValue();
      renderedPortValue = String(port);
      portInputDirty = false;
      post('savePort', { port });
    });
    byId('saveLauncher').addEventListener('click', () => post('saveLauncher', { port: parsePortInputValue() }));
    byId('chooseExecutable').addEventListener('click', () => post('chooseExecutable'));
    byId('clearExecutable').addEventListener('click', () => post('clearExecutable'));
    byId('toggleAuto').addEventListener('click', () => post('toggleAuto'));
    byId('toggleBg').addEventListener('click', () => post('toggleBackground'));
    byId('copyDiagnostics').addEventListener('click', () => post('copyDiagnostics'));
    byId('copySupportBundle').addEventListener('click', () => post('copySupportBundle'));
    byId('openOutputLog').addEventListener('click', () => post('openOutputLog'));
    byId('copyLauncherSteps').addEventListener('click', () => post('copyLauncherSteps'));
    byId('copyManualCommand').addEventListener('click', () => post('copyManualCommand'));
    byId('pauseOnMismatch').addEventListener('change', (e) => post('setPauseOnMismatch', { value: !!e.target.checked }));

    post('ready');
    setInterval(() => post('refresh'), 4000);
  </script>
</body>
</html>`;
}
function buildSupportGuidance(state) {
  if (state.hasExecutableOverride && state.executablePathValid === false) {
    return {
      label: "Fix IDE Path",
      message: "The manual IDE path override is invalid. Clear it or choose a valid executable path before relying on launcher flow."
    };
  }
  const cdpState = String(state.cdpStatus?.state || "");
  if (cdpState === "mcp_only") {
    return {
      label: "MCP Only",
      message: "This session is exposing MCP only, so the fixed CDP launcher workflow is not available here."
    };
  }
  if (!state.savedLauncherPath) {
    return {
      label: "Save Launcher",
      message: "Save an IDE launcher for the selected CDP port so you can reopen the IDE with the expected runtime configuration."
    };
  }
  if (cdpState === "wrong_port") {
    return {
      label: "Reopen Through Launcher",
      message: `The selected CDP port ${state.cdpPort} is not active. Reopen the IDE through the saved launcher or update the selected port.`
    };
  }
  if (cdpState === "connecting") {
    return {
      label: "Wait For CDP",
      message: "The expected CDP port is starting. Keep the IDE open and refresh the panel again in a moment."
    };
  }
  if (cdpState === "ok" && (state.connectionCount || 0) < 1) {
    return {
      label: "Keep IDE Open",
      message: "The expected CDP port is active, but no live CDP connection is registered yet. Give the IDE a moment and refresh if needed."
    };
  }
  if (cdpState === "ok") {
    return {
      label: "Ready",
      message: "CDP looks healthy. You can use Auto Accept or Background Mode when you need it."
    };
  }
  return {
    label: "Check CDP State",
    message: "Verify the selected CDP port and reopen the IDE through the saved launcher if the expected port is missing."
  };
}
function buildSupportHealth(state) {
  const activePorts = Array.isArray(state.cdpStatus?.activePorts) ? state.cdpStatus.activePorts.map((value) => Number(value)) : [];
  const expectedPortActive = activePorts.includes(Number(state.cdpPort)) || String(state.cdpStatus?.state || "") === "ok";
  const cdpConnected = !!state.cdpStatus?.connected || (state.connectionCount || 0) > 0;
  const launcherSaved = !!state.savedLauncherPath;
  const executablePathValid = !state.hasExecutableOverride || state.executablePathValid !== false;
  return {
    launcherSaved,
    expectedPortActive,
    cdpConnected,
    executablePathValid,
    backgroundReady: expectedPortActive && cdpConnected
  };
}
async function buildControlPanelState() {
  const status = await detectCdpRuntimeStatus(cdpPort);
  markCdpRuntimeStatus(status);
  const extensionHostKind = getExtensionHostKind(globalContext);
  const launcherPort = normalizeCdpPort(savedLauncherPort || cdpPort, cdpPort);
  const launcherSteps = buildLauncherManualSteps(savedLauncherPath, launcherPort);
  const exeInfo = resolveEditorExecutable(currentIDE);
  const executableState = getExecutablePreferenceState(exeInfo);
  const activityStats = await getRuntimeActivityStats();
  const state = {
    extensionVersion: getExtensionVersion(globalContext),
    ide: currentIDE,
    platform: process.platform,
    remoteName: vscode.env.remoteName || "",
    extensionHostKind,
    isEnabled,
    backgroundModeEnabled,
    cdpPort,
    pauseOnCdpMismatch,
    cdpStatus: status,
    connectionCount: cdpHandler ? cdpHandler.getConnectionCount() : 0,
    manualLaunchCommand: buildManualLaunchCommand(cdpPort),
    savedLauncherPath,
    savedLauncherPort: launcherPort,
    launcherSteps,
    executablePath: executableState.displayPath,
    executablePathSource: executableState.source,
    executablePathMessage: executableState.message,
    hasExecutableOverride: executableState.hasOverride,
    executablePathValid: executableState.valid,
    activityStats,
    lastRefreshedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  state.guidance = buildSupportGuidance(state);
  state.supportHealth = buildSupportHealth(state);
  return state;
}
function toDiagnosticText(value, fallback = "-") {
  if (value === null || value === void 0)
    return fallback;
  const text = String(value);
  return text.length > 0 ? text : fallback;
}
function toDiagnosticList(values) {
  return Array.isArray(values) && values.length > 0 ? values.map((value) => String(value)).join(", ") : "none";
}
function buildDiagnosticsLines(state) {
  const stats = state.activityStats || null;
  const lines = [
    "Antigravity Auto Accept Diagnostics",
    `generatedAt=${(/* @__PURE__ */ new Date()).toISOString()}`,
    `version=${getExtensionVersion(globalContext)}`,
    `ide=${toDiagnosticText(state.ide)}`,
    `platform=${process.platform}`,
    `remote=${toDiagnosticText(state.remoteName || "local")}`,
    `hostKind=${toDiagnosticText(state.extensionHostKind)}`,
    `workspaceFolders=${Array.isArray(vscode.workspace.workspaceFolders) ? vscode.workspace.workspaceFolders.length : 0}`,
    `enabled=${isEnabled}`,
    `backgroundMode=${backgroundModeEnabled}`,
    `pollIntervalMs=${pollFrequency}`,
    `cdpPort=${state.cdpPort}`,
    `pauseOnCdpMismatch=${pauseOnCdpMismatch}`,
    `cdpState=${toDiagnosticText(state.cdpStatus?.state)}`,
    `cdpMessage=${toDiagnosticText(state.cdpStatus?.message)}`,
    `cdpConnected=${!!state.cdpStatus?.connected}`,
    `cdpActivePorts=${toDiagnosticList(state.cdpStatus?.activePorts)}`,
    `cdpConnections=${state.connectionCount || 0}`,
    `lastRefreshedAt=${toDiagnosticText(state.lastRefreshedAt)}`,
    `guidance.label=${toDiagnosticText(state.guidance?.label)}`,
    `guidance.message=${toDiagnosticText(state.guidance?.message)}`,
    `health.launcherSaved=${state.supportHealth ? String(!!state.supportHealth.launcherSaved) : "-"}`,
    `health.expectedPortActive=${state.supportHealth ? String(!!state.supportHealth.expectedPortActive) : "-"}`,
    `health.cdpConnected=${state.supportHealth ? String(!!state.supportHealth.cdpConnected) : "-"}`,
    `health.executablePathValid=${state.supportHealth ? String(!!state.supportHealth.executablePathValid) : "-"}`,
    `health.backgroundReady=${state.supportHealth ? String(!!state.supportHealth.backgroundReady) : "-"}`,
    `mcpUrl=${toDiagnosticText(state.cdpStatus?.mcp?.url)}`,
    `mcpPort=${toDiagnosticText(state.cdpStatus?.mcp?.port)}`,
    `mcpReachable=${state.cdpStatus?.mcp?.reachable === void 0 ? "-" : String(!!state.cdpStatus.mcp.reachable)}`,
    `savedLauncherPath=${toDiagnosticText(state.savedLauncherPath)}`,
    `savedLauncherPort=${toDiagnosticText(state.savedLauncherPort)}`,
    `manualLaunchCommand=${toDiagnosticText(state.manualLaunchCommand)}`,
    `executablePath=${toDiagnosticText(state.executablePath)}`,
    `executablePathSource=${toDiagnosticText(state.executablePathSource)}`,
    `executablePathValid=${state.executablePathValid === void 0 ? "-" : String(!!state.executablePathValid)}`,
    `runtimeSafeCommands=${runtimeSafeCommands.length}`,
    `discoveredAntigravityCommands=${antigravityDiscoveredCommands.length}`,
    `blockedCommandPatterns=${bannedCommands.length}`
  ];
  if (stats) {
    lines.push(
      `stats.clicks=${stats.clicks || 0}`,
      `stats.permissions=${stats.permissions || 0}`,
      `stats.blocked=${stats.blocked || 0}`,
      `stats.fileEdits=${stats.fileEdits || 0}`,
      `stats.terminalCommands=${stats.terminalCommands || 0}`,
      `stats.lastAction=${toDiagnosticText(stats.lastAction)}`,
      `stats.lastActionLabel=${toDiagnosticText(stats.lastActionLabel)}`
    );
  }
  return lines;
}
async function buildDiagnosticsReport(stateOverride = null) {
  const state = stateOverride || await buildControlPanelState();
  return buildDiagnosticsLines(state).join("\n");
}
async function buildFullSupportBundleReport() {
  const state = await buildControlPanelState();
  const lines = [
    "Antigravity Auto Accept Support Bundle",
    "",
    "[Diagnostics]",
    ...buildDiagnosticsLines(state),
    "",
    "[Launcher Steps]",
    state.launcherSteps || "No launcher saved yet.",
    "",
    "[Manual Launch Command]",
    state.manualLaunchCommand || "-",
    "",
    "[Support Commands]",
    "Antigravity Auto Accept: Open Control Panel",
    "Antigravity Auto Accept: Open Output Log",
    "Antigravity Auto Accept: Copy Diagnostics",
    "Antigravity Auto Accept: Copy Full Support Bundle",
    "Antigravity Auto Accept: Copy Launcher Steps",
    "Antigravity Auto Accept: Copy Manual Launch Command"
  ];
  return lines.join("\n");
}
async function getRuntimeActivityStats() {
  const emptyStats = {
    clicks: 0,
    permissions: 0,
    blocked: 0,
    fileEdits: 0,
    terminalCommands: 0,
    lastAction: "",
    lastActionLabel: ""
  };
  if (!cdpHandler)
    return emptyStats;
  try {
    const stats = await cdpHandler.getStats();
    return {
      ...emptyStats,
      ...stats || {}
    };
  } catch (err) {
    log(`[Support] Failed to collect CDP stats: ${err.message}`);
    return emptyStats;
  }
}
async function handleCopyDiagnostics() {
  try {
    const report = await buildDiagnosticsReport();
    await vscode.env.clipboard.writeText(report);
    log("[Support] Diagnostics copied to clipboard");
    vscode.window.showInformationMessage("Diagnostics copied to clipboard.");
  } catch (err) {
    log(`[Support] Failed to copy diagnostics: ${err.message}`);
    vscode.window.showErrorMessage(`Failed to copy diagnostics: ${err.message}`);
  }
}
async function handleCopySupportBundle() {
  try {
    const report = await buildFullSupportBundleReport();
    await vscode.env.clipboard.writeText(report);
    log("[Support] Full support bundle copied to clipboard");
    vscode.window.showInformationMessage("Full support bundle copied to clipboard.");
  } catch (err) {
    log(`[Support] Failed to copy full support bundle: ${err.message}`);
    vscode.window.showErrorMessage(`Failed to copy full support bundle: ${err.message}`);
  }
}
async function handleCopyLauncherSteps() {
  try {
    const state = await buildControlPanelState();
    await vscode.env.clipboard.writeText(state.launcherSteps || "No launcher saved yet.");
    log("[Support] Launcher steps copied to clipboard");
    vscode.window.showInformationMessage("Launcher steps copied to clipboard.");
  } catch (err) {
    log(`[Support] Failed to copy launcher steps: ${err.message}`);
    vscode.window.showErrorMessage(`Failed to copy launcher steps: ${err.message}`);
  }
}
async function handleCopyManualLaunchCommand() {
  try {
    const state = await buildControlPanelState();
    await vscode.env.clipboard.writeText(state.manualLaunchCommand || "");
    log("[Support] Manual launch command copied to clipboard");
    vscode.window.showInformationMessage("Manual launch command copied to clipboard.");
  } catch (err) {
    log(`[Support] Failed to copy manual launch command: ${err.message}`);
    vscode.window.showErrorMessage(`Failed to copy manual launch command: ${err.message}`);
  }
}
function handleOpenOutputLog() {
  if (!outputChannel) {
    outputChannel = vscode.window.createOutputChannel("Antigravity Auto Accept");
  }
  outputChannel.show(true);
  log("[Support] Output log opened");
}
async function postControlPanelState() {
  if (!controlPanel)
    return;
  try {
    const state = await buildControlPanelState();
    controlPanel.webview.postMessage({ type: "state", state });
    updateStatusBar();
  } catch (err) {
    log(`[Panel] Failed to post state: ${err.message}`);
  }
}
async function openControlPanel(context) {
  if (controlPanel) {
    controlPanel.reveal(vscode.ViewColumn.Active);
    await postControlPanelState();
    return;
  }
  controlPanel = vscode.window.createWebviewPanel(
    "autoAcceptControlPanel",
    "Antigravity Auto Accept: Control Panel",
    vscode.ViewColumn.Active,
    {
      enableScripts: true,
      retainContextWhenHidden: true
    }
  );
  controlPanel.webview.html = getControlPanelHtml();
  controlPanel.onDidDispose(() => {
    controlPanel = null;
  }, null, context.subscriptions);
  controlPanel.webview.onDidReceiveMessage(async (msg) => {
    if (!msg || typeof msg.type !== "string")
      return;
    try {
      if (msg.type === "ready" || msg.type === "refresh") {
        await postControlPanelState();
        return;
      }
      if (msg.type === "savePort") {
        const newPort = normalizeCdpPort(msg.port, cdpPort);
        await vscode.workspace.getConfiguration("autoAcceptFree").update("cdpPort", newPort, vscode.ConfigurationTarget.Global);
        cdpPort = newPort;
        if (isEnabled) {
          await restartPolling();
        }
        vscode.window.showInformationMessage(`CDP port set to ${newPort}.`);
        await postControlPanelState();
        return;
      }
      if (msg.type === "chooseExecutable") {
        const result = await chooseExecutablePathForCurrentIDE();
        if (!result.ok) {
          if (!result.canceled) {
            vscode.window.showErrorMessage(`Executable path update failed: ${result.error}`);
          }
        } else {
          vscode.window.showInformationMessage(`${result.appName} executable path set to:
${result.path}`);
        }
        await postControlPanelState();
        return;
      }
      if (msg.type === "clearExecutable") {
        const result = await clearExecutablePathForCurrentIDE();
        if (!result.ok) {
          vscode.window.showErrorMessage(`Executable path reset failed: ${result.error}`);
        } else {
          vscode.window.showInformationMessage(`${result.appName} executable path override cleared.`);
        }
        await postControlPanelState();
        return;
      }
      if (msg.type === "setPauseOnMismatch") {
        const value = !!msg.value;
        await vscode.workspace.getConfiguration("autoAcceptFree").update("pauseOnCdpMismatch", value, vscode.ConfigurationTarget.Global);
        pauseOnCdpMismatch = value;
        updateStatusBar();
        await postControlPanelState();
        return;
      }
      if (msg.type === "saveLauncher") {
        const launcherPort = normalizeCdpPort(msg.port, cdpPort);
        log(`[Launcher] Save requested for port ${launcherPort}`);
        const result = await saveLauncherForPort(launcherPort);
        if (!result.ok) {
          if (!result.canceled) {
            vscode.window.showErrorMessage(`Save launcher failed: ${result.error}`);
          }
        } else {
          const infoText = `Launcher saved at:
${result.path}

How to open:
${result.instructions}`;
          const infoAction = await vscode.window.showInformationMessage(infoText, { modal: true }, "Copy Steps");
          if (infoAction === "Copy Steps") {
            await vscode.env.clipboard.writeText(result.instructions);
          }
        }
        await postControlPanelState();
        return;
      }
      if (msg.type === "launchWithPort" || msg.type === "setup") {
        vscode.window.showWarningMessage("Launch/setup actions were removed from this panel. Save a launcher file and open the IDE through it.");
        return;
      }
      if (msg.type === "toggleAuto") {
        await handleToggle(globalContext);
        await postControlPanelState();
        return;
      }
      if (msg.type === "toggleBackground") {
        await handleBackgroundToggle(globalContext);
        await postControlPanelState();
        return;
      }
      if (msg.type === "copyDiagnostics") {
        await handleCopyDiagnostics();
        await postControlPanelState();
        return;
      }
      if (msg.type === "copySupportBundle") {
        await handleCopySupportBundle();
        await postControlPanelState();
        return;
      }
      if (msg.type === "openOutputLog") {
        handleOpenOutputLog();
        await postControlPanelState();
        return;
      }
      if (msg.type === "copyLauncherSteps") {
        await handleCopyLauncherSteps();
        await postControlPanelState();
        return;
      }
      if (msg.type === "copyManualCommand") {
        await handleCopyManualLaunchCommand();
        await postControlPanelState();
      }
    } catch (err) {
      vscode.window.showErrorMessage(`Control panel error: ${err.message}`);
    }
  }, null, context.subscriptions);
  await postControlPanelState();
}
async function activate(context) {
  initRalphAndTelegram(context, {
    log,
    getAutoAcceptStatus: () => isEnabled,
    toggleAutoAccept: () => vscode.commands.executeCommand("auto-accept-free.toggle")
  });
  globalContext = context;
  console.log("Antigravity Auto Accept: Activating...");
  try {
    statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    statusBarItem.command = "auto-accept-free.toggle";
    statusBarItem.text = "$(sync~spin) Auto Accept: Loading...";
    statusBarItem.tooltip = "Antigravity Auto Accept is initializing...";
    context.subscriptions.push(statusBarItem);
    statusBarItem.show();
    statusBackgroundItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 99);
    statusBackgroundItem.command = "auto-accept-free.toggleBackground";
    statusBackgroundItem.text = "$(globe) Background: OFF";
    statusBackgroundItem.tooltip = "Background mode works across all agent chats";
    context.subscriptions.push(statusBackgroundItem);
    statusControlPanelItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 98);
    statusControlPanelItem.command = "auto-accept-free.openControlPanel";
    statusControlPanelItem.text = "$(tools) Auto Accept Panel";
    statusControlPanelItem.tooltip = "Open Antigravity Auto Accept Control Panel";
    context.subscriptions.push(statusControlPanelItem);
    statusControlPanelItem.show();
    const config = vscode.workspace.getConfiguration("autoAcceptFree");
    pollFrequency = config.get("pollInterval", 500);
    cdpPort = normalizeCdpPort(config.get("cdpPort", DEFAULT_CDP_PORT), DEFAULT_CDP_PORT);
    pauseOnCdpMismatch = !!config.get("pauseOnCdpMismatch", true);
    antigravityExecutablePath = normalizeExecutablePath(config.get(ANTIGRAVITY_EXECUTABLE_PATH_KEY, ""));
    cursorExecutablePath = normalizeExecutablePath(config.get(CURSOR_EXECUTABLE_PATH_KEY, ""));
    bannedCommands = config.get("bannedCommands", [
      "rm -rf /",
      "rm -rf ~",
      "rm -rf *",
      "format c:",
      "del /f /s /q",
      "rmdir /s /q",
      ":(){:|:&};:",
      "dd if=",
      "mkfs.",
      "> /dev/sda",
      "chmod -R 777 /"
    ]);
    const savedEnabled = context.globalState.get("auto-accept-free-enabled", false);
    isEnabled = !!savedEnabled;
    backgroundModeEnabled = context.globalState.get("auto-accept-free-background", false);
    savedLauncherPath = String(context.globalState.get(SAVED_LAUNCHER_PATH_KEY, "") || "");
    savedLauncherPort = normalizeCdpPort(context.globalState.get(SAVED_LAUNCHER_PORT_KEY, cdpPort), cdpPort);
    currentIDE = detectIDE();
    outputChannel = vscode.window.createOutputChannel("Antigravity Auto Accept");
    context.subscriptions.push(outputChannel);
    logActivationSummary(context);
    log(`Antigravity Auto Accept: Detected ${currentIDE}`);
    log(`Poll interval: ${pollFrequency}ms`);
    log(`CDP port: ${cdpPort}`);
    log(`Pause on mismatch: ${pauseOnCdpMismatch}`);
    if (antigravityExecutablePath) {
      log(`Antigravity executable override: ${antigravityExecutablePath}`);
    }
    if (cursorExecutablePath) {
      log(`Cursor executable override: ${cursorExecutablePath}`);
    }
    if (savedLauncherPath) {
      log(`Saved launcher path: ${savedLauncherPath} (port ${savedLauncherPort})`);
    }
    log(`Blocked command patterns: ${bannedCommands.length}`);
    await refreshRuntimeSafeCommands();
    if (runtimeCommandRefreshTimer) {
      clearInterval(runtimeCommandRefreshTimer);
      runtimeCommandRefreshTimer = null;
    }
    runtimeCommandRefreshTimer = setInterval(() => {
      refreshRuntimeSafeCommands();
    }, 15e3);
    context.subscriptions.push({
      dispose: () => {
        if (runtimeCommandRefreshTimer) {
          clearInterval(runtimeCommandRefreshTimer);
          runtimeCommandRefreshTimer = null;
        }
      }
    });
    try {
      const { CDPHandler } = require_cdp_handler();
      cdpHandler = new CDPHandler(log);
      log("CDP handler initialized");
    } catch (err) {
      log(`Failed to initialize CDP handler: ${err.message}`);
    }
    updateStatusBar();
    context.subscriptions.push(
      vscode.commands.registerCommand("auto-accept-free.toggle", () => handleToggle(context)),
      vscode.commands.registerCommand("auto-accept-free.toggleBackground", () => handleBackgroundToggle(context)),
      vscode.commands.registerCommand("auto-accept-free.setupCDP", () => handleSetupCDP()),
      vscode.commands.registerCommand("auto-accept-free.openControlPanel", () => openControlPanel(context)),
      vscode.commands.registerCommand("auto-accept-free.copyDiagnostics", () => handleCopyDiagnostics()),
      vscode.commands.registerCommand("auto-accept-free.copySupportBundle", () => handleCopySupportBundle()),
      vscode.commands.registerCommand("auto-accept-free.openOutputLog", () => handleOpenOutputLog()),
      vscode.commands.registerCommand("auto-accept-free.copyLauncherSteps", () => handleCopyLauncherSteps()),
      vscode.commands.registerCommand("auto-accept-free.copyManualLaunchCommand", () => handleCopyManualLaunchCommand())
    );
    context.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("autoAcceptFree")) {
          const newConfig = vscode.workspace.getConfiguration("autoAcceptFree");
          pollFrequency = newConfig.get("pollInterval", 500);
          cdpPort = normalizeCdpPort(newConfig.get("cdpPort", DEFAULT_CDP_PORT), DEFAULT_CDP_PORT);
          pauseOnCdpMismatch = !!newConfig.get("pauseOnCdpMismatch", true);
          antigravityExecutablePath = normalizeExecutablePath(newConfig.get(ANTIGRAVITY_EXECUTABLE_PATH_KEY, ""));
          cursorExecutablePath = normalizeExecutablePath(newConfig.get(CURSOR_EXECUTABLE_PATH_KEY, ""));
          bannedCommands = newConfig.get("bannedCommands", []);
          log(`Settings updated: ${pollFrequency}ms, cdpPort=${cdpPort}, pauseOnMismatch=${pauseOnCdpMismatch}, antigravityPath=${antigravityExecutablePath || "-"}, cursorPath=${cursorExecutablePath || "-"}`);
          refreshRuntimeSafeCommands();
          if (isEnabled) {
            restartPolling();
          }
          postControlPanelState();
        }
      })
    );
    if (isEnabled) {
      await startPolling();
    }
    log("Startup setup prompts are disabled; use Control Panel -> Save IDE Launcher.");
    log("Antigravity Auto Accept: Activation complete");
  } catch (error) {
    console.error("CRITICAL ACTIVATION ERROR:", error);
    log(`CRITICAL ERROR: ${error.message}`);
    vscode.window.showErrorMessage(`Antigravity Auto Accept failed to activate: ${error.message}`);
  }
}
async function handleToggle(context) {
  log("=== Toggle triggered ===");
  log(`Previous state: ${isEnabled}`);
  try {
    isEnabled = !isEnabled;
    log(`New state: ${isEnabled}`);
    await context.globalState.update("auto-accept-free-enabled", isEnabled);
    updateStatusBar();
    if (isEnabled) {
      log("Auto Accept: ENABLED");
      vscode.window.showInformationMessage("Antigravity Auto Accept is enabled.");
      await startPolling();
    } else {
      log("Auto Accept: DISABLED");
      await stopPolling();
    }
    postControlPanelState();
    log("=== Toggle completed ===");
  } catch (e) {
    log(`Toggle failed: ${e.message}`);
  }
}
async function handleBackgroundToggle(context) {
  const now = Date.now();
  if (now - lastBackgroundToggleTs < 1200) {
    return;
  }
  lastBackgroundToggleTs = now;
  log("Background toggle clicked");
  const cdpAvailable = cdpHandler ? await cdpHandler.isCDPAvailable(cdpPort, CDP_SCAN_RANGE) : false;
  if (!backgroundModeEnabled && !cdpAvailable) {
    vscode.window.showWarningMessage(`Background mode requires CDP on port ${cdpPort}. Run: Antigravity Auto Accept: Setup CDP`);
    return;
  }
  backgroundModeEnabled = !backgroundModeEnabled;
  await context.globalState.update("auto-accept-free-background", backgroundModeEnabled);
  log(`Background mode: ${backgroundModeEnabled}`);
  if (isEnabled) {
    await restartPolling();
  }
  updateStatusBar();
  postControlPanelState();
}
async function handleSetupCDP() {
  const result = await saveLauncherForPort(cdpPort);
  if (!result.ok) {
    if (!result.canceled) {
      vscode.window.showErrorMessage(`Save launcher failed: ${result.error}`);
    }
    postControlPanelState();
    return;
  }
  const infoText = `Launcher saved at:
${result.path}

How to open:
${result.instructions}`;
  const infoAction = await vscode.window.showInformationMessage(infoText, { modal: true }, "Copy Steps");
  if (infoAction === "Copy Steps") {
    await vscode.env.clipboard.writeText(result.instructions);
  }
  postControlPanelState();
}
async function startPolling() {
  if (pollTimer)
    clearInterval(pollTimer);
  log("Auto Accept: Starting polling...");
  await refreshRuntimeSafeCommands();
  await refreshAntigravityDiscoveredCommands();
  const getCdpConfig = (quiet = false) => ({
    isBackgroundMode: backgroundModeEnabled,
    ide: currentIDE,
    bannedCommands,
    pollInterval: pollFrequency,
    cdpPort,
    cdpPortRange: CDP_SCAN_RANGE,
    quiet
  });
  const currentStatus = await detectCdpRuntimeStatus(cdpPort);
  markCdpRuntimeStatus(currentStatus);
  maybeNotifyCdpMismatch(currentStatus);
  updateStatusBar();
  if (cdpHandler) {
    try {
      await cdpHandler.start(getCdpConfig(false));
      if (cdpRefreshTimer) {
        clearInterval(cdpRefreshTimer);
        cdpRefreshTimer = null;
      }
      cdpRefreshTimer = setInterval(() => {
        if (!isEnabled)
          return;
        cdpHandler.start(getCdpConfig(true)).catch(() => {
        });
      }, 1e3);
    } catch (e) {
      log(`CDP unavailable: ${e.message}`);
    }
  }
  if ((currentIDE || "").toLowerCase() === "antigravity") {
    const cdpConnected = !!(cdpHandler && cdpHandler.getConnectionCount() > 0);
    if (!cdpConnected) {
      log(`CDP not connected on expected port ${cdpPort}.`);
    }
  }
  await executeAcceptCommandsForIDE();
  pollTimer = setInterval(async () => {
    if (!isEnabled)
      return;
    try {
      await refreshAntigravityDiscoveredCommands();
      await executeAcceptCommandsForIDE();
      const now = Date.now();
      const status = await detectCdpRuntimeStatus(cdpPort);
      markCdpRuntimeStatus(status);
      maybeNotifyCdpMismatch(status);
      updateStatusBar();
      if (controlPanel && now - lastControlPanelStatePushTs > 2e3) {
        lastControlPanelStatePushTs = now;
        postControlPanelState();
      }
      if (cdpHandler && now - lastStatsLogTs > 5e3) {
        lastStatsLogTs = now;
        try {
          const stats = await cdpHandler.getStats();
          log(`[CDP] Stats clicks=${stats.clicks || 0} permissions=${stats.permissions || 0} blocked=${stats.blocked || 0} files=${stats.fileEdits || 0} terminals=${stats.terminalCommands || 0} lastAction=${stats.lastAction || "-"} lastActionLabel="${(stats.lastActionLabel || "").replace(/"/g, "'")}"`);
        } catch (e) {
        }
      }
      if (bannedCommands.length > 0) {
      }
    } catch (e) {
    }
  }, pollFrequency);
  log(`Polling started: ${pollFrequency}ms`);
}
async function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (cdpRefreshTimer) {
    clearInterval(cdpRefreshTimer);
    cdpRefreshTimer = null;
  }
  if (cdpHandler) {
    await cdpHandler.stop();
  }
  log("Auto Accept: Polling stopped");
}
async function restartPolling() {
  await stopPolling();
  await startPolling();
}
function updateStatusBar() {
  if (!statusBarItem)
    return;
  if (statusBackgroundItem) {
    statusBackgroundItem.backgroundColor = void 0;
    statusBackgroundItem.color = void 0;
  }
  if (statusControlPanelItem) {
    statusControlPanelItem.backgroundColor = void 0;
    statusControlPanelItem.color = void 0;
  }
  if (isEnabled) {
    let statusText = "ON";
    let icon = "$(check)";
    let tooltip = `Antigravity Auto Accept is active (${pollFrequency}ms)`;
    const cdpConnected = cdpHandler && cdpHandler.getConnectionCount() > 0;
    if ((currentIDE || "").toLowerCase() === "antigravity" && pauseOnCdpMismatch && cdpRuntimeStatus && cdpRuntimeStatus.state !== "ok" && cdpRuntimeStatus.state !== "mcp_only") {
      statusText = "PAUSED";
      icon = "$(warning)";
      tooltip = `${cdpRuntimeStatus.message} Open Control Panel to fix.`;
    } else if (cdpConnected) {
      tooltip += " | CDP connected";
    } else if ((currentIDE || "").toLowerCase() === "antigravity") {
      tooltip += " | CDP disconnected";
    }
    statusBarItem.text = `${icon} Auto Accept: ${statusText}`;
    statusBarItem.tooltip = tooltip;
    statusBarItem.backgroundColor = void 0;
    if (statusControlPanelItem) {
      const panelIcon = statusText === "PAUSED" ? "$(warning)" : "$(tools)";
      statusControlPanelItem.text = `${panelIcon} Auto Accept Panel`;
      statusControlPanelItem.tooltip = "Open Antigravity Auto Accept Control Panel";
      statusControlPanelItem.show();
    }
    if (statusBackgroundItem) {
      if (backgroundModeEnabled) {
        statusBackgroundItem.text = "$(sync~spin) Background: ON";
        statusBackgroundItem.tooltip = "Background mode is active";
      } else {
        statusBackgroundItem.text = "$(globe) Background: OFF";
        statusBackgroundItem.tooltip = "Click to enable background mode";
      }
      statusBackgroundItem.show();
    }
  } else {
    statusBarItem.text = "$(circle-slash) Auto Accept: OFF";
    statusBarItem.tooltip = "Click to enable Antigravity Auto Accept";
    statusBarItem.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
    if (statusControlPanelItem) {
      statusControlPanelItem.text = "$(tools) Auto Accept Panel";
      statusControlPanelItem.tooltip = "Open Antigravity Auto Accept Control Panel";
      statusControlPanelItem.show();
    }
    if (statusBackgroundItem) {
      statusBackgroundItem.hide();
    }
  }
}
function deactivate() {
  disposeRalphAndTelegram();
  if (controlPanel) {
    try {
      controlPanel.dispose();
    } catch (e) {
    }
    controlPanel = null;
  }
  if (runtimeCommandRefreshTimer) {
    clearInterval(runtimeCommandRefreshTimer);
    runtimeCommandRefreshTimer = null;
  }
  stopPolling();
  if (cdpHandler) {
    cdpHandler.stop();
  }
}
module.exports = { activate, deactivate };
