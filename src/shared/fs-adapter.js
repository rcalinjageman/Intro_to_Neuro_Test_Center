/**
 * Repo file adapter for Instructor Studio.
 * Uses the File System Access API (Chrome/Edge) to read & write directly into the
 * local course GitHub repo folder, with a read-only fetch fallback + JSON download
 * for browsers without directory picker support.
 */

export function supportsDirectoryPicker() {
  return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
}

export class RepoAdapter {
  constructor() {
    this.dirHandle = null;
    this.folderName = '';
    this.objectUrls = new Map(); // relativePath -> blob URL for local preview
  }

  get isConnected() {
    return Boolean(this.dirHandle);
  }

  async connectFolder() {
    if (!supportsDirectoryPicker()) {
      throw new Error('Your browser does not support direct folder saving. Use Chrome or Edge, or use Download JSON.');
    }
    const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
    this.dirHandle = handle;
    this.folderName = handle.name;
    this.clearObjectUrls();
    return handle.name;
  }

  clearObjectUrls() {
    for (const url of this.objectUrls.values()) {
      URL.revokeObjectURL(url);
    }
    this.objectUrls.clear();
  }

  async _getFileHandle(relativePath, create = false) {
    if (!this.dirHandle) throw new Error('No local repo folder connected.');
    const parts = relativePath.replace(/\\/g, '/').split('/').filter(Boolean);
    let current = this.dirHandle;
    for (let i = 0; i < parts.length - 1; i++) {
      current = await current.getDirectoryHandle(parts[i], { create });
    }
    return current.getFileHandle(parts[parts.length - 1], { create });
  }

  async readJson(relativePath) {
    if (this.dirHandle) {
      try {
        const fh = await this._getFileHandle(relativePath, false);
        const file = await fh.getFile();
        return JSON.parse(await file.text());
      } catch (err) {
        if (err.name === 'NotFoundError') return null;
        throw err;
      }
    }
    const res = await fetch(`${relativePath}?t=${Date.now()}`);
    if (!res.ok) return null;
    return res.json();
  }

  async writeJson(relativePath, data) {
    const jsonStr = `${JSON.stringify(data, null, 2)}\n`;
    if (this.dirHandle) {
      const fh = await this._getFileHandle(relativePath, true);
      const writable = await fh.createWritable();
      await writable.write(jsonStr);
      await writable.close();
      return { savedToDisk: true, path: relativePath };
    }
    // Fallback download
    const fileName = relativePath.split('/').pop();
    triggerDownload(new Blob([jsonStr], { type: 'application/json' }), fileName);
    return { savedToDisk: false, path: relativePath };
  }

  async writeBinary(relativePath, blob) {
    const cleanPath = relativePath.replace(/\\/g, '/');
    if (this.objectUrls.has(cleanPath)) {
      URL.revokeObjectURL(this.objectUrls.get(cleanPath));
    }
    this.objectUrls.set(cleanPath, URL.createObjectURL(blob));

    if (this.dirHandle) {
      const fh = await this._getFileHandle(cleanPath, true);
      const writable = await fh.createWritable();
      await writable.write(blob);
      await writable.close();
      return { savedToDisk: true, path: cleanPath };
    }
    const fileName = cleanPath.split('/').pop();
    triggerDownload(blob, fileName);
    return { savedToDisk: false, path: cleanPath };
  }

  async deleteFile(relativePath) {
    if (!this.dirHandle) return;
    const parts = relativePath.replace(/\\/g, '/').split('/').filter(Boolean);
    let current = this.dirHandle;
    for (let i = 0; i < parts.length - 1; i++) {
      current = await current.getDirectoryHandle(parts[i], { create: false });
    }
    await current.removeEntry(parts[parts.length - 1]).catch(() => {});
  }

  /**
   * Resolves a repo-relative image path (like "assets/images/ventricles.webp")
   * to a displayable URL whether loaded from disk or via HTTP.
   */
  async resolveImageUrl(relativePath) {
    if (!relativePath) return '';
    if (/^(https?:|data:|blob:)/i.test(relativePath)) return relativePath;
    const cleanPath = relativePath.replace(/\\/g, '/');
    if (this.objectUrls.has(cleanPath)) {
      return this.objectUrls.get(cleanPath);
    }
    if (this.dirHandle) {
      try {
        const fh = await this._getFileHandle(cleanPath, false);
        const file = await fh.getFile();
        const url = URL.createObjectURL(file);
        this.objectUrls.set(cleanPath, url);
        return url;
      } catch {
        // Fall through to relative URL
      }
    }
    return cleanPath;
  }
}

export function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
