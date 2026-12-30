// What the service's page may ask of the app: a folder or a file, chosen in Windows' own
// dialog. Nothing else of the app is reachable from the page.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  chooseFolder: () => ipcRenderer.invoke('choose-folder'),
  chooseFile: (kind) => ipcRenderer.invoke('choose-file', kind === 'picture' ? 'picture' : 'any'),
});
