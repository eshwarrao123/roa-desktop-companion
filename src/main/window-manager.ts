import { BrowserWindow, screen, app } from 'electron';
import path from 'path';
import { fileURLToPath } from 'url';
import { PetPosition } from '@shared/types/pet';
import { SettingsStore, getSettingsStore } from './services/settings-store';

/**
 * Strictly checks whether a navigation/redirect target URL belongs to the
 * application's intended renderer document.
 *
 * - Development mode (`devUrl` provided): exact origin match (scheme + host + port).
 *   Prevents prefix bypasses like `http://localhost.attacker.example/`.
 * - Packaged mode (`devUrl` absent): exact match against the bundled renderer
 *   `index.html` file path. Rejects arbitrary `file://`, `localhost`, and remote URLs.
 */
export function isAllowedAppNavigationUrl(
  targetUrl: string,
  devUrl: string | undefined,
  packagedIndexPath: string
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return false;
  }

  if (devUrl) {
    let allowedOrigin: string;
    try {
      allowedOrigin = new URL(devUrl).origin;
    } catch {
      return false;
    }
    return parsed.origin === allowedOrigin;
  }

  if (parsed.protocol !== 'file:') {
    return false;
  }
  if (parsed.hostname !== '' || parsed.search !== '') {
    return false;
  }

  try {
    // Strip hash before converting file URL to a filesystem path
    const withoutHash = new URL(parsed.href);
    withoutHash.hash = '';
    const resolvedTarget = path.resolve(fileURLToPath(withoutHash));
    const resolvedAllowed = path.resolve(packagedIndexPath);
    return process.platform === 'win32'
      ? resolvedTarget.toLowerCase() === resolvedAllowed.toLowerCase()
      : resolvedTarget === resolvedAllowed;
  } catch {
    return false;
  }
}

export class WindowManager {
  private petWindow: BrowserWindow | null = null;
  private dashboardWindow: BrowserWindow | null = null;
  private settingsStore: SettingsStore;
  private moveDebounceTimer: NodeJS.Timeout | null = null;

  constructor(settingsStore?: SettingsStore) {
    this.settingsStore = settingsStore ?? getSettingsStore();
  }

  public getPetWindow(): BrowserWindow | null {
    return this.petWindow;
  }

  public getDashboardWindow(): BrowserWindow | null {
    return this.dashboardWindow;
  }

  public getPrimaryWorkArea(): { x: number; y: number; width: number; height: number } {
    const primaryDisplay = screen.getPrimaryDisplay();
    return primaryDisplay.workArea;
  }

  public createPetWindow(): BrowserWindow {
    if (this.petWindow && !this.petWindow.isDestroyed()) {
      this.petWindow.show();
      this.petWindow.focus();
      return this.petWindow;
    }

    const primaryDisplay = screen.getPrimaryDisplay();
    const { workArea } = primaryDisplay;

    // Calculate default position: bottom-right
    const defaultX = workArea.x + workArea.width - 220;
    const defaultY = workArea.y + workArea.height - 220;

    const savedPos = this.settingsStore.get('pet.position');
    const alwaysOnTop = this.settingsStore.get('pet.alwaysOnTop');

    let x = savedPos.x;
    let y = savedPos.y;

    // Validate bounds
    if (x <= 0 || x > workArea.x + workArea.width || y <= 0 || y > workArea.y + workArea.height) {
      x = defaultX;
      y = defaultY;
    }

    this.petWindow = new BrowserWindow({
      width: 200,
      height: 200,
      x,
      y,
      transparent: true,
      frame: false,
      alwaysOnTop,
      skipTaskbar: true,
      resizable: false,
      hasShadow: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: false,
        preload: path.join(__dirname, '../preload/index.js'),
      },
    });

    this.applySecurityPolicy(this.petWindow);

    if (this.settingsStore.get('pet.clickThrough')) {
      this.petWindow.setIgnoreMouseEvents(true, { forward: true });
    }

    // Save position on move (debounced)
    this.petWindow.on('move', () => {
      if (!this.petWindow) return;
      if (this.moveDebounceTimer) {
        clearTimeout(this.moveDebounceTimer);
      }
      this.moveDebounceTimer = setTimeout(() => {
        if (!this.petWindow || this.petWindow.isDestroyed()) return;
        const [currentX, currentY] = this.petWindow.getPosition();
        this.settingsStore.set('pet.position', { x: currentX, y: currentY });
      }, 400);
    });

    this.petWindow.on('closed', () => {
      this.petWindow = null;
    });

    this.loadRenderer(this.petWindow, 'pet');
    return this.petWindow;
  }

  public createDashboardWindow(): BrowserWindow {
    if (this.dashboardWindow && !this.dashboardWindow.isDestroyed()) {
      this.dashboardWindow.show();
      this.dashboardWindow.focus();
      return this.dashboardWindow;
    }

    this.dashboardWindow = new BrowserWindow({
      width: 900,
      height: 650,
      minWidth: 750,
      minHeight: 500,
      frame: true,
      transparent: false,
      alwaysOnTop: false,
      title: 'ROA — Desktop Companion',
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: false,
        preload: path.join(__dirname, '../preload/index.js'),
      },
    });

    this.applySecurityPolicy(this.dashboardWindow);

    // Hide instead of destroy on close so app stays alive
    this.dashboardWindow.on('close', (event) => {
      if (!(app as unknown as { isQuitting?: boolean }).isQuitting) {
        event.preventDefault();
        this.dashboardWindow?.hide();
      }
    });

    this.dashboardWindow.on('closed', () => {
      this.dashboardWindow = null;
    });

    this.loadRenderer(this.dashboardWindow, 'dashboard');
    return this.dashboardWindow;
  }

  public showDashboard(): void {
    if (!this.dashboardWindow || this.dashboardWindow.isDestroyed()) {
      this.createDashboardWindow();
    } else {
      this.dashboardWindow.show();
      this.dashboardWindow.focus();
    }
  }

  public hideDashboard(): void {
    if (this.dashboardWindow && !this.dashboardWindow.isDestroyed()) {
      this.dashboardWindow.hide();
    }
  }

  public showPet(): void {
    if (!this.petWindow || this.petWindow.isDestroyed()) {
      this.createPetWindow();
    } else {
      this.petWindow.show();
    }
    this.settingsStore.set('pet.visible', true);
  }

  public hidePet(): void {
    if (this.petWindow && !this.petWindow.isDestroyed()) {
      this.petWindow.hide();
    }
    this.settingsStore.set('pet.visible', false);
  }

  public resetPetPosition(): void {
    if (!this.petWindow || this.petWindow.isDestroyed()) return;
    const primaryDisplay = screen.getPrimaryDisplay();
    const { workArea } = primaryDisplay;
    const x = workArea.x + workArea.width - 220;
    const y = workArea.y + workArea.height - 220;
    this.petWindow.setPosition(x, y);
    this.settingsStore.set('pet.position', { x, y });
  }

  public setPetPosition(pos: PetPosition): void {
    if (!this.petWindow || this.petWindow.isDestroyed()) return;
    this.petWindow.setPosition(pos.x, pos.y);
    this.settingsStore.set('pet.position', pos);
  }

  public setPetAlwaysOnTop(flag: boolean): void {
    if (!this.petWindow || this.petWindow.isDestroyed()) return;
    this.petWindow.setAlwaysOnTop(flag);
    this.settingsStore.set('pet.alwaysOnTop', flag);
  }

  public setPetClickThrough(enabled: boolean): void {
    if (!this.petWindow || this.petWindow.isDestroyed()) return;
    this.petWindow.setIgnoreMouseEvents(enabled, { forward: true });
    this.settingsStore.set('pet.clickThrough', enabled);
  }

  private applySecurityPolicy(win: BrowserWindow): void {
    const rendererIndexPath = path.join(__dirname, '../renderer/index.html');
    const guardNavigation = (event: Electron.Event, url: string): void => {
      const devUrl = process.env['ELECTRON_RENDERER_URL'];
      if (!isAllowedAppNavigationUrl(url, devUrl, rendererIndexPath)) {
        event.preventDefault();
      }
    };

    // Prevent opening any new/popup windows (no remote or unapproved content)
    win.webContents.setWindowOpenHandler(() => {
      return { action: 'deny' };
    });

    // Prevent embedding <webview> tags inside the shared session
    win.webContents.on('will-attach-webview', (event) => {
      event.preventDefault();
    });

    // Lock navigation and redirects strictly to the intended application origin/file
    win.webContents.on('will-navigate', guardNavigation);
    win.webContents.on('will-redirect', guardNavigation);
  }

  private loadRenderer(win: BrowserWindow, view: 'pet' | 'dashboard'): void {
    const devUrl = process.env['ELECTRON_RENDERER_URL'];
    if (devUrl) {
      win.loadURL(`${devUrl}#/${view}`);
    } else {
      win.loadFile(path.join(__dirname, '../renderer/index.html'), {
        hash: `/${view}`,
      });
    }
  }
}

let windowManagerInstance: WindowManager | null = null;

export function getWindowManager(settingsStore?: SettingsStore): WindowManager {
  if (!windowManagerInstance || settingsStore) {
    windowManagerInstance = new WindowManager(settingsStore);
  }
  return windowManagerInstance;
}
