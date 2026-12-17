import { app, BrowserWindow, ipcMain, safeStorage } from 'electron'
import { join } from 'node:path'
import fs from 'node:fs'


// The built directory structure
//
// ├─┬─┬ dist
// │ │ └── index.html
// │ │
// │ ├─┬ dist-electron
// │ │ ├── main.js
// │ │ └── preload.js
// │
process.env.APP_ROOT = join(__dirname, '..')

// 🚧 Use ['ENV_NAME'] avoid vite:define plugin - Vite@2.x
export const VITE_DEV_SERVER_URL = process.env['VITE_DEV_SERVER_URL']
export const MAIN_DIST = join(process.env.APP_ROOT, 'dist-electron')
export const RENDERER_DIST = join(process.env.APP_ROOT, 'dist')

process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL ? join(process.env.APP_ROOT, 'public') : RENDERER_DIST

let win: BrowserWindow | null

function createWindow() {
  console.log('[DEBUG] createWindow called');
  win = new BrowserWindow({
    width: 1200,
    height: 800,
    icon: join(process.env.VITE_PUBLIC as string, 'logo-onomex.png'),
    webPreferences: {
      preload: join(__dirname, 'preload.mjs'),
    },
  })

  // Test active push message to Renderer-process.
  win.webContents.on('did-finish-load', () => {
    win?.webContents.send('main-process-message', (new Date).toLocaleString())
  })

  if (VITE_DEV_SERVER_URL) {
    win.loadURL(VITE_DEV_SERVER_URL)
  } else {
    // win.loadFile('dist/index.html')
    win.loadFile(join(RENDERER_DIST, 'index.html'))
  }
}

app.on('window-all-closed', () => {
  console.log('[DEBUG] window-all-closed event triggered');
  if (process.platform !== 'darwin') {
    app.quit()
    win = null
  }
})

app.on('activate', () => {
  console.log('[DEBUG] activate event triggered');
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow()
  }
})

// Silence harmless Chromium disk cache corruption warnings by disabling it
app.commandLine.appendSwitch('disable-http-cache');
app.commandLine.appendSwitch('ignore-certificate-errors');

app.on('certificate-error', (event, _webContents, _url, _error, _certificate, callback) => {
  event.preventDefault()
  callback(true)
})

app.whenReady().then(() => {
  console.log('[DEBUG] App is ready, initializing...');
  createWindow()

  // --- Auth Storage Handlers ---
  const authPath = join(app.getPath('userData'), 'auth.dat')

  ipcMain.handle('auth:store-token', (_, token: string, outletId: string) => {
    console.log('[DEBUG] IPC handle: auth:store-token called for outlet:', outletId);
    try {
      if (safeStorage.isEncryptionAvailable()) {
        const encrypted = safeStorage.encryptString(JSON.stringify({ token, outletId }))
        fs.writeFileSync(authPath, encrypted)
        return true
      }
      return false
    } catch (e) {
      console.error('Failed to store token', e)
      return false
    }
  })

  ipcMain.handle('auth:get-token', () => {
    console.log('[DEBUG] IPC handle: auth:get-token called');
    try {
      if (fs.existsSync(authPath) && safeStorage.isEncryptionAvailable()) {
        const encrypted = fs.readFileSync(authPath)
        const decrypted = safeStorage.decryptString(encrypted)
        return JSON.parse(decrypted) // { token, outletId }
      }
      return null
    } catch (e) {
      console.error('Failed to read token', e)
      return null
    }
  })

  ipcMain.handle('auth:clear-token', () => {
    console.log('[DEBUG] IPC handle: auth:clear-token called');
    if (fs.existsSync(authPath)) fs.unlinkSync(authPath)
    return true
  })

  // --- Printing Handlers ---
  ipcMain.handle('print:get-printers', async (event) => {
    console.log('[DEBUG] IPC handle: print:get-printers called');
    try {
      return await event.sender.getPrintersAsync()
    } catch (e) {
      console.error("Failed to get printers", e)
      return []
    }
  })

  const sendRenderIpc = (
    win: BrowserWindow,
    channel: string,
    payload: Record<string, unknown>,
    timeoutMs = 5000
  ) => {
    return new Promise<void>((resolve, reject) => {
      const replyChannel = `${channel}-reply`;
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          ipcMain.removeListener(replyChannel, onReply);
          reject(new Error(`Timed out waiting for ${replyChannel}`));
        }
      }, timeoutMs);

      const onReply = (event: Electron.IpcMainEvent, res: { status: boolean; error?: string }) => {
        if (event.sender !== win.webContents) return;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          ipcMain.removeListener(replyChannel, onReply);
          if (res?.status) {
            resolve();
          } else {
            reject(new Error(res?.error || `Renderer failed on ${channel}`));
          }
        }
      };

      ipcMain.on(replyChannel, onReply);
      win.webContents.send(channel, payload);
    });
  };

  type PrintOptions = { width?: string; copies?: number; silent?: boolean };
  const executePrintJob = async (printerName: string, data: Record<string, unknown>[], options?: PrintOptions) => {
    console.log('[DEBUG] executePrintJob for printer:', printerName, 'with data items:', data?.length);
    if (!printerName) {
      return { success: false, error: 'No printer specified.' };
    }
    let printWin: BrowserWindow | null = null;
    try {
      const isPDF = printerName.toLowerCase().includes('pdf');
      const paperWidth = options?.width || '80mm';
      const copies = options?.copies || 1;
      const silent = options?.silent !== undefined ? options.silent : !isPDF;

      // Windows 80mm thermal drivers (e.g. POS80ENG) cap printable width at ~72mm (72070 microns).
      // Passing 80000 microns causes Windows PrintTicket validation to fall back to Min/Default (16mm slice).
      const isNarrow = paperWidth === '58mm' || paperWidth === '57mm' || paperWidth === '44mm';
      const widthMicrons = isNarrow ? 48000 : 72000;
      const widthPx = isNarrow ? 181 : 272;

      const templatePath = fs.existsSync(join(process.env.APP_ROOT, 'node_modules/electron-pos-printer/dist/renderer/index.html'))
        ? join(process.env.APP_ROOT, 'node_modules/electron-pos-printer/dist/renderer/index.html')
        : join(process.env.VITE_PUBLIC as string, 'print.html');

      printWin = new BrowserWindow({
        width: widthPx,
        height: 1200,
        show: false,
        webPreferences: {
          nodeIntegration: true,
          contextIsolation: false,
        },
      });

      await printWin.loadFile(templatePath);
      await printWin.webContents.insertCSS(`
        @page { margin: 0 !important; page-break-before: auto !important; }
        html, body { margin: 0 !important; padding: 0 !important; width: 100% !important; height: auto !important; background: #fff !important; }
      `);
      await sendRenderIpc(printWin, 'body-init', { width: '100%', margin: '0' });

      for (const [lineIndex, line] of data.entries()) {
        await sendRenderIpc(printWin, 'render-line', { line, lineIndex });
      }

      const measuredPx: number = await printWin.webContents.executeJavaScript(`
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

      // Convert px (96 dpi) to microns (1px = 264.5833 microns) with bottom margin buffer,
      // and ensure height > width so Portrait orientation is never swapped/clipped by Chromium.
      const heightMicrons = Math.max(
        Math.ceil((measuredPx + 24) * 264.5833),
        widthMicrons + 5000
      );

      // Physical Windows thermal drivers (e.g. POS80ENG) reject arbitrary custom heights
      // and fall back to CustomMediaSize.DefaultValue (16015 microns = 16mm slice).
      // Use the printer's native default roll page size (e.g. 72mm*3276mm with StripBlanks)
      // for physical printers, and exact custom pageSize only for PDF virtual printers.
      const printOptions: Electron.WebContentsPrintOptions = {
        silent,
        printBackground: true,
        deviceName: printerName,
        copies,
        margins: { marginType: 'none' },
        ...(isPDF
          ? { pageSize: { width: widthMicrons, height: heightMicrons } }
          : { usePrinterDefaultPageSize: true }),
      };

      console.log('[DEBUG] Printing options:', {
        printerName,
        isPDF,
        measuredPx,
        usePrinterDefaultPageSize: !isPDF,
        ...(isPDF ? { widthMicrons, heightMicrons } : {}),
      });

      await new Promise<void>((resolve, reject) => {
        printWin!.webContents.print(
          printOptions,
          (success, failureReason) => {
            if (!success) {
              reject(new Error(failureReason || 'Print job failed'));
            } else {
              resolve();
            }
          }
        );
      });

      return { success: true };
    } catch (error: unknown) {
      console.error("Print Error:", error);
      const message = error instanceof Error ? error.message : String(error ?? 'Unknown print error');
      return { success: false, error: message || 'Unknown print error' };
    } finally {
      if (printWin && !printWin.isDestroyed()) {
        printWin.close();
      }
    }
  };

  ipcMain.handle('print:kot', async (_, printerName: string, data: Record<string, unknown>[], options?: PrintOptions) => {
    return executePrintJob(printerName, data, options);
  });

  ipcMain.handle('print:receipt', async (_, printerName: string, data: Record<string, unknown>[], options?: PrintOptions) => {
    return executePrintJob(printerName, data, options);
  });
})
