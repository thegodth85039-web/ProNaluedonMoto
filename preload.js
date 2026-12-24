const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('ecuAPI', {
  isDesktop: true,
  getPathForFile: (file) => {
    try {
      if (webUtils && typeof webUtils.getPathForFile === 'function') {
        return webUtils.getPathForFile(file);
      }
    } catch (_) {}
    return (file && file.path) ? file.path : '';
  },

  openFile: (options) => ipcRenderer.invoke('dialog:openFile', options),
  saveFile: (options) => ipcRenderer.invoke('dialog:saveFile', options),
  saveNewBin: (options) => ipcRenderer.invoke('dialog:saveNewBin', options),

  romLibraryPickFolder: () => ipcRenderer.invoke('romLibrary:pickFolder'),
  romLibraryScanFolder: (folderPath) => ipcRenderer.invoke('romLibrary:scanFolder', folderPath),
  romLibraryReadFile: (options) => ipcRenderer.invoke('romLibrary:readFile', options),
  romLibraryInitTemplate: (options) => ipcRenderer.invoke('romLibrary:initTemplate', options),

  listSerialPorts: () => ipcRenderer.invoke('ports:list'),
  setPreferredSerialPort: (comName) => ipcRenderer.invoke('serial:setPreferredPort', comName),

  elmWifiConnect: (opts) => ipcRenderer.invoke('elmWifi:connect', opts),
  elmWifiCommand: (cmd, timeoutMs) => ipcRenderer.invoke('elmWifi:command', cmd, timeoutMs),
  elmWifiDisconnect: () => ipcRenderer.invoke('elmWifi:disconnect'),

  j2534Discover: () => ipcRenderer.invoke('j2534:discover'),
  j2534Connect: (opts) => ipcRenderer.invoke('j2534:connect', opts),
  j2534ObdRequest: (cmdHex) => ipcRenderer.invoke('j2534:obdRequest', cmdHex),
  j2534Disconnect: () => ipcRenderer.invoke('j2534:disconnect'),

  garageLoad: () => ipcRenderer.invoke('garage:load'),
  garageSave: (data) => ipcRenderer.invoke('garage:save', data),

  tuneWriteTempRom: (opts) => ipcRenderer.invoke('tune:writeTempRom', opts),
  ecmLibraryList: () => ipcRenderer.invoke('ecmLibrary:list'),
  ecmLibraryReadFile: (opts) => ipcRenderer.invoke('ecmLibrary:readFile', opts),
  ecmLibraryUpload: (opts) => ipcRenderer.invoke('ecmLibrary:upload', opts),
  ecmLibraryDelete: (opts) => ipcRenderer.invoke('ecmLibrary:delete', opts),
  ecuDbList: () => ipcRenderer.invoke('ecuDb:list'),
  ecuDbRegister: (opts) => ipcRenderer.invoke('ecuDb:register', opts),
  ecuDbRemove: (ecmidHex) => ipcRenderer.invoke('ecuDb:remove', ecmidHex),
  ftdiDiscover: () => ipcRenderer.invoke('ftdi:discover'),
  ftdiProbe: (opts) => ipcRenderer.invoke('ftdi:probe', opts),
  ftdiPreFlight: (opts) => ipcRenderer.invoke('ftdi:preFlight', opts),
  ftdiFlash: (opts) => ipcRenderer.invoke('ftdi:flash', opts),
  ftdiReadRom: (opts) => ipcRenderer.invoke('ftdi:readRom', opts),
  ftdiCancelReadRom: () => ipcRenderer.invoke('ftdi:cancelReadRom'),
  ftdiLiveStart: (opts) => ipcRenderer.invoke('ftdiLive:start', opts),
  ftdiLiveStop: () => ipcRenderer.invoke('ftdiLive:stop'),
  ftdiLiveStatus: () => ipcRenderer.invoke('ftdiLive:status'),
  ftdiLiveReadDtcs: () => ipcRenderer.invoke('ftdiLive:readDtcs'),
  ftdiLiveClearDtcs: () => ipcRenderer.invoke('ftdiLive:clearDtcs'),
  ftdiLiveRescan: () => ipcRenderer.invoke('ftdiLive:rescan'),
  onFtdiLiveEvent: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on('ftdiLive:event', handler);
    return () => ipcRenderer.removeListener('ftdiLive:event', handler);
  },
  hondaEcuDetect: () => ipcRenderer.invoke('hondaEcu:detect'),
  hondaEcuRun: (opts) => ipcRenderer.invoke('hondaEcu:run', opts),
  hondaEcuOpenDownloadGuide: () => ipcRenderer.invoke('hondaEcu:openDownloadGuide'),
  getPowerState: () => ipcRenderer.invoke('system:getPowerState'),
  onFlashProgress: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on('flash:progress', handler);
    return () => ipcRenderer.removeListener('flash:progress', handler);
  },

  licenseGetStatus: () => ipcRenderer.invoke('license:getStatus'),
  licenseActivate: (key) => ipcRenderer.invoke('license:activate', key),
  licenseDeactivate: () => ipcRenderer.invoke('license:deactivate'),

  updaterGetState: () => ipcRenderer.invoke('updater:getState'),
  updaterCheck: () => ipcRenderer.invoke('updater:check'),
  updaterSetServerUrl: (url) => ipcRenderer.invoke('updater:setServerUrl', url),
  updaterOpenCustomDownload: () => ipcRenderer.invoke('updater:openCustomDownload'),
  updaterDownload: () => ipcRenderer.invoke('updater:download'),
  updaterInstall: () => ipcRenderer.invoke('updater:install'),
  updaterOpenReleases: () => ipcRenderer.invoke('updater:openReleases'),
  onUpdaterStatus: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on('updater:status', handler);
    return () => ipcRenderer.removeListener('updater:status', handler);
  },

  fetchAnnouncements: () => ipcRenderer.invoke('announcements:fetch'),
  sendPresenceHeartbeat: (payload) => ipcRenderer.invoke('presence:heartbeat', payload),
  openExternalUrl: (url) => ipcRenderer.invoke('system:openExternal', url)
});
