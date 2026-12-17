Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
//#region \0rolldown/runtime.js
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
	if (from && typeof from === "object" || typeof from === "function") for (var keys = __getOwnPropNames(from), i = 0, n = keys.length, key; i < n; i++) {
		key = keys[i];
		if (!__hasOwnProp.call(to, key) && key !== except) __defProp(to, key, {
			get: ((k) => from[k]).bind(null, key),
			enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
		});
	}
	return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", {
	value: mod,
	enumerable: true
}) : target, mod));
//#endregion
let electron = require("electron");
let node_path = require("node:path");
let node_fs = require("node:fs");
node_fs = __toESM(node_fs);
//#region electron/main.ts
process.env.APP_ROOT = (0, node_path.join)(__dirname, "..");
var VITE_DEV_SERVER_URL = process.env["VITE_DEV_SERVER_URL"];
var MAIN_DIST = (0, node_path.join)(process.env.APP_ROOT, "dist-electron");
var RENDERER_DIST = (0, node_path.join)(process.env.APP_ROOT, "dist");
process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL ? (0, node_path.join)(process.env.APP_ROOT, "public") : RENDERER_DIST;
var win;
function createWindow() {
	console.log("[DEBUG] createWindow called");
	win = new electron.BrowserWindow({
		width: 1200,
		height: 800,
		icon: (0, node_path.join)(process.env.VITE_PUBLIC, "logo-onomex.png"),
		webPreferences: { preload: (0, node_path.join)(__dirname, "preload.mjs") }
	});
	win.webContents.on("did-finish-load", () => {
		win?.webContents.send("main-process-message", (/* @__PURE__ */ new Date()).toLocaleString());
	});
	if (VITE_DEV_SERVER_URL) win.loadURL(VITE_DEV_SERVER_URL);
	else win.loadFile((0, node_path.join)(RENDERER_DIST, "index.html"));
}
electron.app.on("window-all-closed", () => {
	console.log("[DEBUG] window-all-closed event triggered");
	if (process.platform !== "darwin") {
		electron.app.quit();
		win = null;
	}
});
electron.app.on("activate", () => {
	console.log("[DEBUG] activate event triggered");
	if (electron.BrowserWindow.getAllWindows().length === 0) createWindow();
});
electron.app.commandLine.appendSwitch("disable-http-cache");
electron.app.commandLine.appendSwitch("ignore-certificate-errors");
electron.app.on("certificate-error", (event, _webContents, _url, _error, _certificate, callback) => {
	event.preventDefault();
	callback(true);
});
electron.app.whenReady().then(() => {
	console.log("[DEBUG] App is ready, initializing...");
	createWindow();
	const authPath = (0, node_path.join)(electron.app.getPath("userData"), "auth.dat");
	electron.ipcMain.handle("auth:store-token", (_, token, outletId) => {
		console.log("[DEBUG] IPC handle: auth:store-token called for outlet:", outletId);
		try {
			if (electron.safeStorage.isEncryptionAvailable()) {
				const encrypted = electron.safeStorage.encryptString(JSON.stringify({
					token,
					outletId
				}));
				node_fs.default.writeFileSync(authPath, encrypted);
				return true;
			}
			return false;
		} catch (e) {
			console.error("Failed to store token", e);
			return false;
		}
	});
	electron.ipcMain.handle("auth:get-token", () => {
		console.log("[DEBUG] IPC handle: auth:get-token called");
		try {
			if (node_fs.default.existsSync(authPath) && electron.safeStorage.isEncryptionAvailable()) {
				const encrypted = node_fs.default.readFileSync(authPath);
				const decrypted = electron.safeStorage.decryptString(encrypted);
				return JSON.parse(decrypted);
			}
			return null;
		} catch (e) {
			console.error("Failed to read token", e);
			return null;
		}
	});
	electron.ipcMain.handle("auth:clear-token", () => {
		console.log("[DEBUG] IPC handle: auth:clear-token called");
		if (node_fs.default.existsSync(authPath)) node_fs.default.unlinkSync(authPath);
		return true;
	});
	electron.ipcMain.handle("print:get-printers", async (event) => {
		console.log("[DEBUG] IPC handle: print:get-printers called");
		try {
			return await event.sender.getPrintersAsync();
		} catch (e) {
			console.error("Failed to get printers", e);
			return [];
		}
	});
	const sendRenderIpc = (win, channel, payload, timeoutMs = 5e3) => {
		return new Promise((resolve, reject) => {
			const replyChannel = `${channel}-reply`;
			let settled = false;
			const timer = setTimeout(() => {
				if (!settled) {
					settled = true;
					electron.ipcMain.removeListener(replyChannel, onReply);
					reject(/* @__PURE__ */ new Error(`Timed out waiting for ${replyChannel}`));
				}
			}, timeoutMs);
			const onReply = (event, res) => {
				if (event.sender !== win.webContents) return;
				if (!settled) {
					settled = true;
					clearTimeout(timer);
					electron.ipcMain.removeListener(replyChannel, onReply);
					if (res?.status) resolve();
					else reject(new Error(res?.error || `Renderer failed on ${channel}`));
				}
			};
			electron.ipcMain.on(replyChannel, onReply);
			win.webContents.send(channel, payload);
		});
	};
	const executePrintJob = async (printerName, data, options) => {
		console.log("[DEBUG] executePrintJob for printer:", printerName, "with data items:", data?.length);
		if (!printerName) return {
			success: false,
			error: "No printer specified."
		};
		let printWin = null;
		try {
			const isPDF = printerName.toLowerCase().includes("pdf");
			const paperWidth = options?.width || "80mm";
			const copies = options?.copies || 1;
			const silent = options?.silent !== void 0 ? options.silent : !isPDF;
			const isNarrow = paperWidth === "58mm" || paperWidth === "57mm" || paperWidth === "44mm";
			const widthMicrons = isNarrow ? 48e3 : 72e3;
			const widthPx = isNarrow ? 181 : 272;
			const templatePath = node_fs.default.existsSync((0, node_path.join)(process.env.APP_ROOT, "node_modules/electron-pos-printer/dist/renderer/index.html")) ? (0, node_path.join)(process.env.APP_ROOT, "node_modules/electron-pos-printer/dist/renderer/index.html") : (0, node_path.join)(process.env.VITE_PUBLIC, "print.html");
			printWin = new electron.BrowserWindow({
				width: widthPx,
				height: 1200,
				show: false,
				webPreferences: {
					nodeIntegration: true,
					contextIsolation: false
				}
			});
			await printWin.loadFile(templatePath);
			await printWin.webContents.insertCSS(`
        @page { margin: 0 !important; page-break-before: auto !important; }
        html, body { margin: 0 !important; padding: 0 !important; width: 100% !important; height: auto !important; background: #fff !important; }
      `);
			await sendRenderIpc(printWin, "body-init", {
				width: "100%",
				margin: "0"
			});
			for (const [lineIndex, line] of data.entries()) await sendRenderIpc(printWin, "render-line", {
				line,
				lineIndex
			});
			const measuredPx = await printWin.webContents.executeJavaScript(`
        new Promise((resolve) => {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              const main = document.getElementById('main');
              const h = Math.max(
                document.body.scrollHeight || 0,
                document.body.clientHeight || 0,
                main ? main.scrollHeight : 0,
                main ? main.offsetHeight : 0
              );
              resolve(Math.ceil(h));
            });
          });
        })
      `);
			const heightMicrons = Math.max(Math.ceil((measuredPx + 24) * 264.5833), widthMicrons + 5e3);
			const printOptions = {
				silent,
				printBackground: true,
				deviceName: printerName,
				copies,
				margins: { marginType: "none" },
				...isPDF ? { pageSize: {
					width: widthMicrons,
					height: heightMicrons
				} } : { usePrinterDefaultPageSize: true }
			};
			console.log("[DEBUG] Printing options:", {
				printerName,
				isPDF,
				measuredPx,
				usePrinterDefaultPageSize: !isPDF,
				...isPDF ? {
					widthMicrons,
					heightMicrons
				} : {}
			});
			await new Promise((resolve, reject) => {
				printWin.webContents.print(printOptions, (success, failureReason) => {
					if (!success) reject(new Error(failureReason || "Print job failed"));
					else resolve();
				});
			});
			return { success: true };
		} catch (error) {
			console.error("Print Error:", error);
			return {
				success: false,
				error: (error instanceof Error ? error.message : String(error ?? "Unknown print error")) || "Unknown print error"
			};
		} finally {
			if (printWin && !printWin.isDestroyed()) printWin.close();
		}
	};
	electron.ipcMain.handle("print:kot", async (_, printerName, data, options) => {
		return executePrintJob(printerName, data, options);
	});
	electron.ipcMain.handle("print:receipt", async (_, printerName, data, options) => {
		return executePrintJob(printerName, data, options);
	});
});
//#endregion
exports.MAIN_DIST = MAIN_DIST;
exports.RENDERER_DIST = RENDERER_DIST;
exports.VITE_DEV_SERVER_URL = VITE_DEV_SERVER_URL;
