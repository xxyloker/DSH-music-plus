/**
 * dsh-music-plus — browser half.
 *
 * Registers a retro classic mini player into the left sidebar's
 * `sidebar.footer.action` slot. The host half supplies a scanned local
 * library over /api/dsh-music-plus; files picked in the browser are kept
 * locally in IndexedDB and can be mixed into the same playlist.
 */
window.__ModuleLoader__.load({
  id: 'dsh-music-plus',

  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const API_BASE = '/api/dsh-music-plus';
    const STORAGE_KEY = 'dsh-music-plus:state:v1';
    const POSITION_KEY = 'dsh-music-plus:position:v1';
    const AUTH_KEYS = {
      files: 'dsh-music-plus:authorized:files:v1',
      library: 'dsh-music-plus:authorized:library:v1',
    };
    const DB_NAME = 'dsh-music-plus';
    const DB_STORE = 'localTracks';
    const EQ_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
    const EQ_LABELS = ['31', '62', '125', '250', '500', '1K', '2K', '4K', '8K', '16K'];
    // Presets are tuned for the 10 bands above, starting at 31 Hz:
    // 31 / 62 / 125 / 250 / 500 / 1K / 2K / 4K / 8K / 16K.
    const EQ_PRESETS = [
      { id: 'pop', labelKey: 'presetPop', preamp: 0, gains: [0, 2, 3, 2, 0, -1, 1, 2, 3, 2] },
      { id: 'rock', labelKey: 'presetRock', preamp: -2, gains: [4, 3, 2, 0, -1, -1, 1, 3, 4, 4] },
      { id: 'classical', labelKey: 'presetClassical', preamp: 0, gains: [2, 2, 1, 0, 0, 0, 1, 2, 3, 3] },
      { id: 'dance', labelKey: 'presetDance', preamp: -2, gains: [5, 4, 3, 1, 0, 0, 1, 3, 4, 4] },
      { id: 'electronic', labelKey: 'presetElectronic', preamp: -3, gains: [6, 5, 3, 0, -1, 0, 2, 4, 5, 4] },
      { id: 'vocal', labelKey: 'presetVocal', preamp: -1, gains: [-3, -2, -1, 1, 3, 4, 3, 2, 0, -1] },
      { id: 'bass', labelKey: 'presetBass', preamp: -4, gains: [8, 7, 6, 4, 2, 0, 0, 0, 0, 0] },
      { id: 'treble', labelKey: 'presetTreble', preamp: -2, gains: [-3, -2, -1, 0, 0, 1, 3, 5, 6, 7] },
      { id: 'live', labelKey: 'presetLive', preamp: -1, gains: [-1, 0, 1, 2, 2, 2, 2, 3, 3, 2] },
    ];
    const AUDIO_EXTENSIONS = ['mp3', 'wma', 'wav', 'aac', 'flac', 'm4a', 'm4b', 'ogg', 'oga', 'opus', 'webm', 'weba'];
    const AUDIO_EXT_SET = new Set(AUDIO_EXTENSIONS);
    const MIME_EXT = {
      'audio/mpeg': 'mp3',
      'audio/mp3': 'mp3',
      'audio/wav': 'wav',
      'audio/x-wav': 'wav',
      'audio/wave': 'wav',
      'audio/flac': 'flac',
      'audio/x-flac': 'flac',
      'audio/aac': 'aac',
      'audio/mp4': 'm4a',
      'audio/x-m4a': 'm4a',
      'audio/x-ms-wma': 'wma',
      'audio/ogg': 'ogg',
      'audio/opus': 'opus',
      'audio/webm': 'weba',
    };
    const DEFAULT_TRANSCODE_EXTENSIONS = ['wma'];

    // ---------------------------------------------------------------------
    // Pure helpers (also exported through __testables for node tests)
    // ---------------------------------------------------------------------

    function clamp(value, min, max) {
      const number = Number(value);
      if (!Number.isFinite(number)) return min;
      return Math.min(max, Math.max(min, number));
    }

    function extOf(name) {
      const match = /\.([a-zA-Z0-9]+)$/.exec(String(name || ''));
      return match ? match[1].toLowerCase() : '';
    }

    function isAudioFileName(name) {
      return AUDIO_EXT_SET.has(extOf(name));
    }

    function isAudioFile(file) {
      if (!file) return false;
      if (isAudioFileName(file.name)) return true;
      return typeof file.type === 'string' && file.type.startsWith('audio/');
    }

    function formatTime(seconds) {
      const total = Number.isFinite(Number(seconds)) && Number(seconds) > 0 ? Math.floor(Number(seconds)) : 0;
      const hours = Math.floor(total / 3600);
      const minutes = Math.floor((total % 3600) / 60);
      const rest = total % 60;
      const mm = String(minutes).padStart(2, '0');
      const ss = String(rest).padStart(2, '0');
      return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
    }

    function formatDuration(seconds) {
      const value = Number(seconds);
      if (!Number.isFinite(value) || value <= 0) return '--:--';
      return formatTime(value);
    }

    function parseTrackName(fileName) {
      const raw = String(fileName || '').trim();
      const ext = extOf(raw);
      let base = ext ? raw.slice(0, -(ext.length + 1)) : raw;
      let track = '';
      const trackMatch = /^\s*(\d{1,3})\s*[.\-_\u3001]\s*(.+)$/.exec(base);
      if (trackMatch) {
        track = String(Number(trackMatch[1]));
        if (track === '0') track = '';
        base = trackMatch[2].trim();
      }
      let artist = '';
      let title = base.trim();
      const sep = title.indexOf(' - ');
      if (sep > 0) {
        artist = title.slice(0, sep).trim();
        title = title.slice(sep + 3).trim();
      }
      if (!title) title = raw;
      return { title, artist, album: '', track, genre: '' };
    }

    function str(value, max = 400) {
      if (typeof value !== 'string') return '';
      return value.trim().slice(0, max);
    }

    function sanitizeTrack(raw, fallbackSource) {
      if (!raw || typeof raw !== 'object') return null;
      const id = str(raw.id, 8192);
      if (!id) return null;
      const source = raw.source === 'local' || raw.source === 'host' ? raw.source : fallbackSource;
      if (source !== 'local' && source !== 'host') return null;
      const fileName = str(raw.fileName, 800) || str(raw.name, 800);
      const parsed = parseTrackName(fileName);
      const title = str(raw.title, 400) || parsed.title || fileName || id;
      const artist = str(raw.artist, 400) || '';
      const album = str(raw.album, 400) || '';
      const track = str(raw.track, 32) || '';
      const genre = str(raw.genre, 200) || '';
      const ext = (str(raw.ext, 16) || extOf(fileName)).toLowerCase();
      const durationNumber = Number(raw.duration);
      const duration = Number.isFinite(durationNumber) && durationNumber > 0 ? durationNumber : 0;
      return { id, source, title, artist, album, track, genre, ext, fileName, duration };
    }

    function joinTrackName(track) {
      if (!track) return '';
      const artist = str(track.artist);
      const title = str(track.title) || str(track.fileName) || 'Unknown';
      return artist ? `${artist} - ${title}` : title;
    }

    function formatBalanceLabel(value) {
      const number = Number(value) || 0;
      const percent = Math.round(Math.abs(number) * 100);
      if (percent === 0) return 'C';
      return `${number < 0 ? 'L' : 'R'}${percent}`;
    }

    function makeLocalId() {
      try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
          return `local:${crypto.randomUUID()}`;
        }
      } catch {
        // fall through
      }
      return `local:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    }

    // ---------------------------------------------------------------------
    // UI copy (lightweight bilingual dictionary; follows navigator language)
    // ---------------------------------------------------------------------

    const TEXTS = {
      zh: {
        prev: '上一首',
        play: '播放',
        pause: '暂停',
        stop: '停止',
        next: '下一首',
        eject: '导入本地音频文件',
        seek: '播放进度',
        volume: '音量',
        balance: '声道平衡',
        volumeShort: '音量',
        balanceShort: '平衡',
        shuffle: '随机播放',
        repeat: '列表循环',
        repeatOne: '单曲循环',
        eq: '均衡器',
        playlist: '播放列表',
        shuffleShort: '随机',
        repeatShort: '循环',
        repeatOneShort: '单曲',
        eqShort: '均衡',
        playlistShort: '列表',
        statusPlay: '播放',
        statusPause: '暂停',
        statusStop: '停止',
        statusLoad: '载入',
        idleMarquee: 'DSH MUSIC PLUS  ·  CLASSIC SKIN',
        emptyMarquee: '没有歌曲 — 点击导入按钮，或将音频文件拖到这里',
        playlistTitle: '播放列表',
        addFiles: '添加音频文件',
        addLibrary: '从宿主曲库添加（选择音乐文件夹）',
        removeSelected: '移除选中歌曲',
        clearPlaylist: '清空播放列表',
        closePlaylist: '收起播放列表',
        closeEq: '关闭均衡器',
        minimize: '最小化',
        restore: '恢复',
        addShort: '添加',
        libShort: '曲库',
        removeShort: '移除',
        clearShort: '清空',
        emptyPlaylist: '播放列表为空\n点击导入按钮或「添加」导入本地音频（MP3 / WMA / WAV / AAC / FLAC）\n也可以把文件直接拖进来',
        dragHint: '松开以添加音频文件',
        libSyncing: '...',
        libError: '曲库!',
        libAdded: '从宿主曲库添加了 {n} 首',
        libNoNew: '宿主曲库没有新歌',
        libEmpty: '宿主曲库里没有找到音频文件（点击「曲库」选择音乐文件夹）',
        libFailed: '读取宿主曲库失败：{msg}',
        addedLocal: '已添加 {n} 个本地音频文件',
        noAudioFiles: '没有可用的音频文件',
        tracksCount: '{n} 首',
        libReady: '曲库 {n}',
        eqTitle: '均衡器',
        eqPreamp: '增益',
        eqOn: '开',
        eqOff: '关',
        eqReset: '重置',
        presetLabel: '预设',
        presetPop: '流行',
        presetRock: '摇滚',
        presetClassical: '古典',
        presetDance: '舞曲',
        presetElectronic: '电子',
        presetVocal: '人声',
        presetBass: '重低音',
        presetTreble: '高音',
        presetLive: '现场',
        eqBandTitle: '频段 {label}：{value} dB',
        eqPreampTitle: '增益：{value} dB',
        errPlayback: '无法播放：文件格式不受支持或文件不可用',
        errWma: 'WMA 需要宿主端 ffmpeg 转码：安装 ffmpeg 或设置 DSH_FFMPEG_PATH 后重启 DSH',
        errLocalWma: '本地添加的 WMA 无法在浏览器中直接播放；请把 WMA 放入宿主曲库目录后用「曲库」添加',
        errMissingFile: '无法播放：本地文件数据已丢失',
        compactPlay: '播放 / 继续',
        compactPause: '暂停',
        compactHint: 'DSH Music Plus — 点击播放 / 暂停',
        authTitle: 'DSH Music Plus 请求访问本地音频',
        authFilesTitle: 'DSH Music Plus 请求读取本地音频文件',
        authLibraryTitle: 'DSH Music Plus 请求读取本地音乐文件夹',
        authMessage: 'DSH Music Plus 需要读取你选择的本地音频文件，并保存在当前浏览器本地。文件只在本机播放，不会上传到互联网。是否允许？',
        authLibraryMessage: 'DSH Music Plus 需要读取你选择的本地音乐文件夹，并扫描其中的音频文件。文件只在本机播放，不会上传到互联网。是否允许？',
        authAllow: '允许并选择',
        authCancel: '取消',
        libDirFailed: '设置曲库文件夹失败：{msg}',
        libPickUnavailable: '当前环境无法打开文件夹选择器',
      },
      en: {
        prev: 'Previous',
        play: 'Play',
        pause: 'Pause',
        stop: 'Stop',
        next: 'Next',
        eject: 'Import local audio files',
        seek: 'Seek',
        volume: 'Volume',
        balance: 'Balance',
        volumeShort: 'VOL',
        balanceShort: 'BAL',
        shuffle: 'Shuffle',
        repeat: 'Repeat',
        repeatOne: 'Repeat one',
        eq: 'Equalizer',
        playlist: 'Playlist',
        shuffleShort: 'SHFL',
        repeatShort: 'LOOP',
        repeatOneShort: 'ONE',
        eqShort: 'EQ',
        playlistShort: 'PL',
        statusPlay: 'PLAY',
        statusPause: 'PAUSE',
        statusStop: 'STOP',
        statusLoad: 'LOAD',
        idleMarquee: 'DSH MUSIC PLUS  ·  CLASSIC SKIN',
        emptyMarquee: 'No tracks — press EJECT to import, or drop audio files here',
        playlistTitle: 'PLAYLIST',
        addFiles: 'Add audio files',
        addLibrary: 'Add from host library (choose music folder)',
        removeSelected: 'Remove selected track',
        clearPlaylist: 'Clear playlist',
        closePlaylist: 'Collapse playlist',
        closeEq: 'Close equalizer',
        minimize: 'Minimize',
        restore: 'Restore',
        addShort: 'ADD',
        libShort: 'LIB',
        removeShort: 'REM',
        clearShort: 'CLEAR',
        emptyPlaylist: 'Playlist is empty\nPress ADD or EJECT to import local audio (MP3 / WMA / WAV / AAC / FLAC)\nYou can also drop files here',
        dragHint: 'Drop to add audio files',
        libSyncing: '...',
        libError: 'LIB!',
        libAdded: 'Added {n} tracks from the host library',
        libNoNew: 'No new tracks in the host library',
        libEmpty: 'No audio files found in the host library (click LIB to choose a music folder)',
        libFailed: 'Host library request failed: {msg}',
        addedLocal: 'Added {n} local audio files',
        noAudioFiles: 'No audio files to add',
        tracksCount: '{n} tracks',
        libReady: 'LIB {n}',
        eqTitle: 'EQUALIZER',
        eqPreamp: 'GAIN',
        eqOn: 'ON',
        eqOff: 'OFF',
        eqReset: 'RESET',
        presetLabel: 'Preset',
        presetPop: 'Pop',
        presetRock: 'Rock',
        presetClassical: 'Classical',
        presetDance: 'Dance',
        presetElectronic: 'Electronic',
        presetVocal: 'Vocal',
        presetBass: 'Bass Booster',
        presetTreble: 'Treble',
        presetLive: 'Live',
        eqBandTitle: 'Band {label}: {value} dB',
        eqPreampTitle: 'Gain: {value} dB',
        errPlayback: 'Cannot play: unsupported format or unavailable file',
        errWma: 'WMA needs host-side ffmpeg transcoding: install ffmpeg or set DSH_FFMPEG_PATH, then restart DSH',
        errLocalWma: 'Locally added WMA files cannot play in the browser; put them in a host music folder and use LIB',
        errMissingFile: 'Cannot play: local file data is missing',
        compactPlay: 'Play / resume',
        compactPause: 'Pause',
        compactHint: 'DSH Music Plus — click to play / pause',
        authTitle: 'DSH Music Plus requests access to local audio',
        authFilesTitle: 'DSH Music Plus requests access to local audio files',
        authLibraryTitle: 'DSH Music Plus requests access to a local music folder',
        authMessage: 'DSH Music Plus needs to read the local audio files you choose and store them in this browser. Files stay on this machine and are never uploaded. Allow access?',
        authLibraryMessage: 'DSH Music Plus needs to read the music folder you choose and scan the audio files inside it. Files stay on this machine and are never uploaded. Allow access?',
        authAllow: 'Allow and choose',
        authCancel: 'Cancel',
        libDirFailed: 'Could not set the library folder: {msg}',
        libPickUnavailable: 'The folder picker is unavailable in this environment',
      },
    };

    function detectLanguage() {
      try {
        const lang = (typeof navigator !== 'undefined' && navigator.language) || 'zh-CN';
        return String(lang).toLowerCase().startsWith('zh') ? 'zh' : 'en';
      } catch {
        return 'zh';
      }
    }

    function createTranslator(lang) {
      const dictionary = TEXTS[lang] || TEXTS.zh;
      return { ...TEXTS.zh, ...dictionary };
    }

    // ---------------------------------------------------------------------
    // Local browser authorization (ask once, then remember)
    // ---------------------------------------------------------------------

    function authKeyFor(action) {
      return action === 'library' ? AUTH_KEYS.library : AUTH_KEYS.files;
    }

    function hasLocalAuthorization(action) {
      try {
        return typeof window !== 'undefined' && window.localStorage.getItem(authKeyFor(action)) === '1';
      } catch {
        return false;
      }
    }

    function rememberLocalAuthorization(action) {
      try {
        if (typeof window !== 'undefined') window.localStorage.setItem(authKeyFor(action), '1');
      } catch {
        // Storage unavailable: the in-memory flow still works for this click.
      }
    }


    // ---------------------------------------------------------------------
    // IndexedDB (persists files picked in the browser)
    // ---------------------------------------------------------------------

    function openDb() {
      return new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
          reject(new Error('IndexedDB unavailable'));
          return;
        }
        let request;
        try {
          request = indexedDB.open(DB_NAME, 1);
        } catch (error) {
          reject(error);
          return;
        }
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(DB_STORE)) {
            db.createObjectStore(DB_STORE, { keyPath: 'id' });
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error('IndexedDB open failed'));
        request.onblocked = () => reject(new Error('IndexedDB blocked'));
      });
    }

    function idbRequest(db, mode, operation) {
      return new Promise((resolve, reject) => {
        let tx;
        try {
          tx = db.transaction(DB_STORE, mode);
        } catch (error) {
          reject(error);
          return;
        }
        const store = tx.objectStore(DB_STORE);
        let request;
        try {
          request = operation(store);
        } catch (error) {
          reject(error);
          return;
        }
        tx.oncomplete = () => resolve(request ? request.result : undefined);
        tx.onerror = () => reject(tx.error || (request && request.error) || new Error('IndexedDB transaction failed'));
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
      });
    }

    // ---------------------------------------------------------------------
    // Engine: owns the Audio element, Web Audio graph, state and persistence
    // ---------------------------------------------------------------------

    function createEngine() {
      const T = createTranslator(detectLanguage());
      const API = API_BASE;

      let state = {
        ready: false,
        playlist: [],
        currentIndex: -1,
        selectedIndex: -1,
        playing: false,
        stopped: true,
        loading: false,
        currentTime: 0,
        duration: 0,
        volume: 0.8,
        balance: 0,
        shuffle: false,
        repeat: false,
        repeatOne: false,
        eqEnabled: false,
        eqGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        preamp: 0,
        eqPreset: '',
        playlistOpen: true,
        eqOpen: false,
        minimized: false,
        error: null,
        notice: null,
        hostStatus: 'idle',
        hostError: null,
        hostCount: 0,
        hostFeatures: { transcode: false },
      };

      const listeners = new Set();
      const objectUrls = new Map();
      const localRecords = new Map();
      const hostById = new Map();
      let hostTracks = [];
      let shuffleOrder = [];
      let audio = null;
      let graph = null;
      let graphAttempted = false;
      let started = false;
      let disposed = false;
      let currentUrl = null;
      let pendingSeek = null;
      let currentTranscode = false;
      let wantPlaying = false;
      let seededHost = false;
      let persistTimer = null;
      let noticeTimer = null;
      let lastPositionSave = 0;
      let hostPromise = null;
      let dbPromise = null;
      let lastTimeEmit = 0;
      const probeQueue = [];
      const probing = new Set();
      const probeFailed = new Set();
      let activeProbes = 0;

      function getSnapshot() {
        return state;
      }

      function subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      }

      function emit() {
        for (const listener of Array.from(listeners)) {
          try {
            listener();
          } catch {
            // ignore subscriber errors
          }
        }
      }

      function commit(patch) {
        if (disposed) return;
        state = { ...state, ...patch };
        emit();
      }

      function getDb() {
        if (!dbPromise) {
          dbPromise = openDb().catch(() => null);
        }
        return dbPromise;
      }

      async function loadAllLocalRecords() {
        const db = await getDb();
        if (!db) return [];
        try {
          const records = await idbRequest(db, 'readonly', (store) => store.getAll());
          return Array.isArray(records) ? records : [];
        } catch {
          return [];
        }
      }

      async function saveLocalRecord(record) {
        const db = await getDb();
        if (!db) return false;
        try {
          await idbRequest(db, 'readwrite', (store) => store.put(record));
          return true;
        } catch {
          return false;
        }
      }

      async function deleteLocalRecord(id) {
        const db = await getDb();
        if (!db) return;
        try {
          await idbRequest(db, 'readwrite', (store) => store.delete(id));
        } catch {
          // ignore
        }
      }

      async function clearLocalRecords() {
        const db = await getDb();
        if (!db) return;
        try {
          await idbRequest(db, 'readwrite', (store) => store.clear());
        } catch {
          // ignore
        }
      }

      function ensureObjectUrl(id, blob) {
        if (!blob) return null;
        const existing = objectUrls.get(id);
        if (existing) return existing;
        try {
          const url = URL.createObjectURL(blob);
          objectUrls.set(id, url);
          return url;
        } catch {
          return null;
        }
      }

      function revokeObjectUrl(id) {
        const url = objectUrls.get(id);
        if (url) {
          try {
            URL.revokeObjectURL(url);
          } catch {
            // ignore
          }
          objectUrls.delete(id);
        }
      }

      function trackFromLocalRecord(record, preferred) {
        if (!record || typeof record.id !== 'string') return null;
        const fileName = str(record.fileName || record.name, 800) || 'audio';
        const parsed = parseTrackName(fileName);
        const base = sanitizeTrack({
          id: record.id,
          source: 'local',
          title: str(record.title) || parsed.title,
          artist: str(record.artist) || parsed.artist,
          album: str(record.album) || '',
          track: str(record.track) || parsed.track,
          genre: str(record.genre) || '',
          ext: str(record.ext) || extOf(fileName),
          fileName,
          duration: record.duration || 0,
        }, 'local');
        if (!base) return null;
        if (preferred && preferred.source === 'local' && Number(preferred.duration) > 0) {
          base.duration = Number(preferred.duration);
        }
        return base;
      }

      function drainProbeQueue() {
        while (activeProbes < 2 && probeQueue.length > 0) {
          const id = probeQueue.shift();
          const track = state.playlist.find((item) => item.id === id);
          if (!track) {
            probing.delete(id);
            continue;
          }
          const url = urlFor(track, false);
          if (!url) {
            probing.delete(id);
            continue;
          }
          activeProbes += 1;
          let settled = false;
          let probeAudio = null;
          let timer = null;
          const finish = (duration, ok) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            if (probeAudio) {
              try {
                probeAudio.onloadedmetadata = null;
                probeAudio.onerror = null;
                probeAudio.removeAttribute('src');
                probeAudio.load();
              } catch {
                // ignore
              }
            }
            activeProbes = Math.max(0, activeProbes - 1);
            probing.delete(id);
            if (ok && duration > 0) updateTrackDurationById(id, duration);
            else probeFailed.add(id);
            drainProbeQueue();
          };
          timer = setTimeout(() => finish(0, false), 8000);
          try {
            probeAudio = new Audio();
            probeAudio.preload = 'metadata';
            probeAudio.onloadedmetadata = () => {
              const duration = Number.isFinite(probeAudio.duration) && probeAudio.duration > 0 ? probeAudio.duration : 0;
              finish(duration, duration > 0);
            };
            probeAudio.onerror = () => finish(0, false);
            probeAudio.src = url;
          } catch {
            finish(0, false);
          }
        }
      }

      function ensureDuration(trackId) {
        if (disposed || !trackId) return;
        if (probing.has(trackId) || probeFailed.has(trackId)) return;
        const track = state.playlist.find((item) => item.id === trackId);
        if (!track || Number(track.duration) > 0) return;
        // Probing a WMA would trigger an expensive transcode just for its
        // duration; fill it in when the track actually plays instead.
        if (track.ext === 'wma') return;
        probing.add(trackId);
        probeQueue.push(trackId);
        drainProbeQueue();
      }

      function readPrefs() {
        try {
          const raw = window.localStorage.getItem(STORAGE_KEY);
          if (!raw) return null;
          const parsed = JSON.parse(raw);
          return parsed && typeof parsed === 'object' ? parsed : null;
        } catch {
          return null;
        }
      }

      function prefsToPatch(prefs) {
        const patch = {};
        if (Number.isFinite(Number(prefs.volume))) patch.volume = clamp(prefs.volume, 0, 1);
        if (Number.isFinite(Number(prefs.balance))) {
          const restored = clamp(prefs.balance, -1, 1);
          patch.balance = Math.abs(restored) < 0.015 ? 0 : restored;
        }
        if (typeof prefs.shuffle === 'boolean') patch.shuffle = prefs.shuffle;
        if (typeof prefs.repeat === 'boolean') patch.repeat = prefs.repeat;
        if (typeof prefs.repeatOne === 'boolean') patch.repeatOne = prefs.repeatOne;
        if (typeof prefs.eqEnabled === 'boolean') patch.eqEnabled = prefs.eqEnabled;
        if (Array.isArray(prefs.eqGains) && prefs.eqGains.length === EQ_FREQUENCIES.length) {
          patch.eqGains = prefs.eqGains.map((value) => clamp(value, -12, 12));
        }
        if (Number.isFinite(Number(prefs.preamp))) patch.preamp = clamp(prefs.preamp, -12, 12);
        if (typeof prefs.eqPreset === 'string' && EQ_PRESETS.some((preset) => preset.id === prefs.eqPreset)) {
          patch.eqPreset = prefs.eqPreset;
        }
        if (typeof prefs.playlistOpen === 'boolean') patch.playlistOpen = prefs.playlistOpen;
        if (typeof prefs.eqOpen === 'boolean') patch.eqOpen = prefs.eqOpen;
        if (typeof prefs.minimized === 'boolean') patch.minimized = prefs.minimized;
        return patch;
      }

      function storedTrack(track) {
        return {
          id: track.id,
          source: track.source,
          title: track.title,
          artist: track.artist,
          album: track.album,
          track: track.track,
          genre: track.genre,
          ext: track.ext,
          fileName: track.fileName,
          duration: track.duration || 0,
        };
      }

      function persistNow() {
        if (disposed) return;
        try {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
            v: 1,
            seededHost,
            playlist: state.playlist.map(storedTrack),
            currentIndex: state.currentIndex,
            volume: state.volume,
            balance: state.balance,
            shuffle: state.shuffle,
            repeat: state.repeat,
            repeatOne: state.repeatOne,
            eqEnabled: state.eqEnabled,
            eqGains: state.eqGains,
            preamp: state.preamp,
            eqPreset: state.eqPreset,
            playlistOpen: state.playlistOpen,
            eqOpen: state.eqOpen,
            minimized: state.minimized,
          }));
        } catch {
          // storage quota / private mode
        }
      }

      function schedulePersist() {
        if (disposed || persistTimer) return;
        persistTimer = setTimeout(() => {
          persistTimer = null;
          persistNow();
        }, 250);
      }

      function savePosition(force = false) {
        if (disposed || !state.ready) return;
        const track = state.currentIndex >= 0 ? state.playlist[state.currentIndex] : null;
        if (!track) return;
        const now = Date.now();
        if (!force && now - lastPositionSave < 2000) return;
        lastPositionSave = now;
        try {
          window.localStorage.setItem(POSITION_KEY, JSON.stringify({
            id: track.id,
            time: Number(state.currentTime) || 0,
          }));
        } catch {
          // ignore
        }
      }

      function readPosition(trackId) {
        try {
          const raw = window.localStorage.getItem(POSITION_KEY);
          if (!raw) return 0;
          const parsed = JSON.parse(raw);
          if (parsed && parsed.id === trackId && Number.isFinite(Number(parsed.time))) {
            return Math.max(0, Number(parsed.time));
          }
        } catch {
          // ignore
        }
        return 0;
      }

      function setNotice(text, tone = 'info') {
        if (disposed) return;
        if (noticeTimer) {
          clearTimeout(noticeTimer);
          noticeTimer = null;
        }
        commit({ notice: text ? { text, tone } : null });
        if (text) {
          noticeTimer = setTimeout(() => {
            noticeTimer = null;
            if (!disposed) commit({ notice: null });
          }, 5000);
        }
      }

      function urlFor(track, transcode = false) {
        if (!track) return null;
        if (track.source === 'local') return objectUrls.get(track.id) || null;
        let url = `${API}/stream?id=${encodeURIComponent(track.id)}`;
        if (transcode) url += '&transcode=1';
        return url;
      }

      function updateMediaSession(track) {
        if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
        try {
          if (!track) {
            navigator.mediaSession.metadata = null;
            return;
          }
          const title = track.title || track.fileName || 'Unknown';
          const artist = track.artist || 'DSH Music Plus';
          navigator.mediaSession.metadata = new MediaMetadata({
            title,
            artist,
            album: track.album || 'DSH Music Plus',
          });
        } catch {
          // ignore
        }
      }

      function setupMediaSession() {
        if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
        const handlers = {
          play: () => engine.play(),
          pause: () => engine.pause(),
          stop: () => engine.stop(),
          previoustrack: () => engine.prev(),
          nexttrack: () => engine.next(),
          seekto: (details) => {
            if (details && Number.isFinite(details.seekTime)) engine.seek(details.seekTime);
          },
        };
        for (const [action, handler] of Object.entries(handlers)) {
          try {
            navigator.mediaSession.setActionHandler(action, handler);
          } catch {
            // unsupported action
          }
        }
      }

      function clearMediaSessionHandlers() {
        if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
        for (const action of ['play', 'pause', 'stop', 'previoustrack', 'nexttrack', 'seekto']) {
          try {
            navigator.mediaSession.setActionHandler(action, null);
          } catch {
            // ignore
          }
        }
        try {
          navigator.mediaSession.metadata = null;
        } catch {
          // ignore
        }
      }

      function ensureAudioGraph() {
        if (graph || graphAttempted || !audio) return;
        graphAttempted = true;
        try {
          const AudioContextClass = window.AudioContext || window.webkitAudioContext;
          if (!AudioContextClass) return;
          const ctx = new AudioContextClass();
          const source = ctx.createMediaElementSource(audio);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 128;
          analyser.smoothingTimeConstant = 0.72;
          const preamp = ctx.createGain();
          const filters = EQ_FREQUENCIES.map((frequency) => {
            const filter = ctx.createBiquadFilter();
            filter.type = 'peaking';
            filter.frequency.value = frequency;
            filter.Q.value = 1.1;
            filter.gain.value = 0;
            return filter;
          });
          const volume = ctx.createGain();
          let panner = null;
          let node = source;
          node.connect(analyser);
          node = analyser;
          if (typeof ctx.createStereoPanner === 'function') {
            panner = ctx.createStereoPanner();
            node.connect(panner);
            node = panner;
          }
          node.connect(preamp);
          node = preamp;
          for (const filter of filters) {
            node.connect(filter);
            node = filter;
          }
          node.connect(volume);
          volume.connect(ctx.destination);
          graph = { ctx, analyser, preamp, filters, volume, panner };
          applyAudioSettings();
        } catch {
          graph = null;
        }
      }

      function applyAudioSettings() {
        if (!audio && !graph) return;
        const volumeLevel = clamp(state.volume, 0, 1);
        const balanceLevel = clamp(state.balance, -1, 1);
        if (graph) {
          const preampLinear = state.eqEnabled ? Math.pow(10, clamp(state.preamp, -12, 12) / 20) : 1;
          graph.preamp.gain.value = preampLinear;
          graph.volume.gain.value = volumeLevel;
          if (graph.panner) graph.panner.pan.value = balanceLevel;
          for (let i = 0; i < graph.filters.length; i += 1) {
            graph.filters[i].gain.value = state.eqEnabled ? clamp(state.eqGains[i] || 0, -12, 12) : 0;
          }
          if (audio) audio.volume = 1;
        } else if (audio) {
          audio.volume = volumeLevel;
        }
      }

      function playbackErrorFor(track) {
        if (track && track.ext === 'wma') {
          if (track.source === 'local') return T.errLocalWma;
          if (!(state.hostFeatures && state.hostFeatures.transcode)) return T.errWma;
        }
        return T.errPlayback;
      }

      function playAudio() {
        if (!audio) return;
        wantPlaying = true;
        ensureAudioGraph();
        const start = () => {
          const playedSrc = audio ? audio.src : '';
          let promise;
          try {
            promise = audio.play();
          } catch (error) {
            wantPlaying = false;
            const track = state.currentIndex >= 0 ? state.playlist[state.currentIndex] : null;
            commit({ playing: false, stopped: true, loading: false, error: playbackErrorFor(track) });
            return;
          }
          if (promise && typeof promise.catch === 'function') {
            promise.catch((error) => {
              if (disposed) return;
              if (error && error.name === 'AbortError') return;
              // A newer load (or transcode retry) replaced the source; ignore
              // the stale play() rejection from the previous one.
              if (playedSrc && audio && audio.src !== playedSrc) return;
              wantPlaying = false;
              const track = state.currentIndex >= 0 ? state.playlist[state.currentIndex] : null;
              commit({ playing: false, stopped: true, loading: false, error: playbackErrorFor(track) });
            });
          }
        };
        if (graph && graph.ctx && graph.ctx.state === 'suspended') {
          try {
            graph.ctx.resume().then(start, start);
            return;
          } catch {
            // fall through
          }
        }
        start();
      }

      function rebuildShuffleOrder(currentIndex = state.currentIndex) {
        const length = state.playlist.length;
        if (!state.shuffle || length === 0) {
          shuffleOrder = [];
          return;
        }
        const order = Array.from({ length }, (_, index) => index);
        for (let i = length - 1; i > 0; i -= 1) {
          const j = Math.floor(Math.random() * (i + 1));
          const tmp = order[i];
          order[i] = order[j];
          order[j] = tmp;
        }
        if (currentIndex >= 0 && currentIndex < length) {
          const pos = order.indexOf(currentIndex);
          if (pos > 0) {
            order.splice(pos, 1);
            order.unshift(currentIndex);
          }
        }
        shuffleOrder = order;
      }

      function rotateShuffleTo(index) {
        if (!state.shuffle) return;
        if (shuffleOrder.length !== state.playlist.length) {
          rebuildShuffleOrder(index);
          return;
        }
        const pos = shuffleOrder.indexOf(index);
        if (pos < 0) {
          rebuildShuffleOrder(index);
        } else if (pos > 0) {
          shuffleOrder = shuffleOrder.slice(pos).concat(shuffleOrder.slice(0, pos));
        }
      }

      function pickAdjacent(direction) {
        const length = state.playlist.length;
        if (length === 0) return -1;
        const current = state.currentIndex;
        if (state.shuffle) {
          if (shuffleOrder.length !== length) rebuildShuffleOrder(current);
          if (!shuffleOrder.length) return -1;
          if (current < 0) return shuffleOrder[0];
          const pos = shuffleOrder.indexOf(current);
          if (pos < 0) {
            rebuildShuffleOrder(current);
            return current >= 0 ? shuffleOrder[Math.min(1, shuffleOrder.length - 1)] : shuffleOrder[0];
          }
          let nextPos = pos + direction;
          if (nextPos < 0) {
            if (!state.repeat) return -1;
            nextPos = length - 1;
          }
          if (nextPos >= length) {
            if (!state.repeat) return -1;
            nextPos = 0;
          }
          return shuffleOrder[nextPos];
        }
        if (current < 0) return direction > 0 ? 0 : length - 1;
        let next = current + direction;
        if (next < 0) {
          if (!state.repeat) return current;
          next = length - 1;
        }
        if (next >= length) {
          if (!state.repeat) return -1;
          next = 0;
        }
        return next;
      }

      function updateCurrentTrackDuration(duration) {
        const index = state.currentIndex;
        if (index < 0 || index >= state.playlist.length) return;
        const track = state.playlist[index];
        const value = Number(duration);
        if (!Number.isFinite(value) || value <= 0) return;
        if (Math.abs((track.duration || 0) - value) < 0.25) return;
        const playlist = state.playlist.slice();
        playlist[index] = { ...track, duration: value };
        commit({ playlist });
        schedulePersist();
      }

      function updateTrackDurationById(id, duration) {
        const value = Number(duration);
        if (!Number.isFinite(value) || value <= 0) return;
        const index = state.playlist.findIndex((track) => track.id === id);
        if (index < 0) return;
        const track = state.playlist[index];
        if (Math.abs((track.duration || 0) - value) < 0.25) return;
        const playlist = state.playlist.slice();
        playlist[index] = { ...track, duration: value };
        const patch = { playlist };
        if (index === state.currentIndex) patch.duration = value;
        commit(patch);
        schedulePersist();
      }

      function primeTrack(index, options = {}) {
        const track = state.playlist[index];
        if (!track || !audio) return false;
        const transcode = Boolean(
          options.transcode
          || (track.source === 'host' && state.hostFeatures && state.hostFeatures.transcode && DEFAULT_TRANSCODE_EXTENSIONS.includes(track.ext)),
        );
        const url = urlFor(track, transcode);
        if (!url) {
          commit({
            currentIndex: index,
            selectedIndex: index,
            playing: false,
            stopped: true,
            loading: false,
            error: T.errMissingFile,
          });
          return false;
        }
        const startAt = Number.isFinite(Number(options.startAt)) && Number(options.startAt) > 0 ? Number(options.startAt) : 0;
        pendingSeek = startAt > 0 ? startAt : null;
        currentTranscode = transcode;
        const sameUrl = currentUrl === url;
        if (!sameUrl) {
          currentUrl = url;
          try {
            audio.src = url;
            audio.load();
          } catch {
            // ignore; error event reports playback failures
          }
        }
        wantPlaying = Boolean(options.play);
        commit({
          currentIndex: index,
          selectedIndex: index,
          currentTime: startAt,
          duration: track.duration || 0,
          error: null,
          loading: true,
          playing: false,
          stopped: !options.play,
        });
        updateMediaSession(track);
        if (sameUrl) {
          try {
            if (startAt > 0) audio.currentTime = startAt;
            else if (options.restart || audio.ended) audio.currentTime = 0;
          } catch {
            // ignore
          }
          if (options.play) playAudio();
          else if (!audio.paused) audio.pause();
        } else if (options.play) {
          playAudio();
        }
        return true;
      }

      function stopAudioElement() {
        if (!audio) return;
        try {
          audio.pause();
          audio.removeAttribute('src');
          audio.load();
        } catch {
          // ignore
        }
        currentUrl = null;
        currentTranscode = false;
        pendingSeek = null;
        wantPlaying = false;
      }

      function applyHostUpdate(append) {
        const currentTrack = state.currentIndex >= 0 ? state.playlist[state.currentIndex] : null;
        let changed = false;
        const existing = new Set(state.playlist.map((track) => track.id));
        const nextList = state.playlist.map((track) => {
          existing.add(track.id);
          if (track.source !== 'host') return track;
          const fresh = hostById.get(track.id);
          if (!fresh) return track;
          const merged = { ...fresh, duration: track.duration || 0 };
          if (
            track.title !== merged.title || track.artist !== merged.artist || track.album !== merged.album
            || track.track !== merged.track || track.genre !== merged.genre || track.ext !== merged.ext
            || track.fileName !== merged.fileName
          ) {
            changed = true;
          }
          return merged;
        });
        let addedCount = 0;
        if (append) {
          for (const track of hostTracks) {
            if (existing.has(track.id)) continue;
            existing.add(track.id);
            nextList.push(track);
            addedCount += 1;
          }
        }
        if (!changed && addedCount === 0) return 0;
        commit({ playlist: nextList });
        const nextCurrent = state.currentIndex >= 0 ? nextList[state.currentIndex] : null;
        if (nextCurrent && currentTrack && nextCurrent.id === currentTrack.id) {
          updateMediaSession(nextCurrent);
        }
        if (state.currentIndex < 0 && nextList.length > 0) {
          commit({ currentIndex: 0, selectedIndex: 0 });
          rebuildShuffleOrder(0);
          primeTrack(0, { play: false });
        } else {
          rebuildShuffleOrder(state.currentIndex);
        }
        schedulePersist();
        return addedCount;
      }

      async function fetchHostLibrary(refresh) {
        const response = await fetch(`${API}/tracks${refresh ? '?refresh=1' : ''}`, {
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { accept: 'application/json' },
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (!data || typeof data !== 'object' || !Array.isArray(data.tracks)) {
          throw new Error('Invalid library response');
        }
        return data;
      }

      function syncHost(options = {}) {
        if (disposed) return Promise.resolve({ ok: false });
        if (hostPromise) return hostPromise;
        commit({ hostStatus: 'loading', hostError: null });
        hostPromise = (async () => {
          try {
            const data = await fetchHostLibrary(options.refresh === true);
            if (disposed) return { ok: false };
            const fresh = [];
            for (const raw of data.tracks) {
              const track = sanitizeTrack({ ...raw, source: 'host' }, 'host');
              if (track) fresh.push(track);
            }
            hostTracks = fresh;
            hostById.clear();
            for (const track of fresh) hostById.set(track.id, track);
            const features = { transcode: Boolean(data.features && data.features.transcode === true) };
            commit({ hostFeatures: features, hostCount: fresh.length });
            const added = applyHostUpdate(options.append === true);
            commit({ hostStatus: 'ready', hostError: null, hostCount: fresh.length });
            return { ok: true, added, count: fresh.length };
          } catch (error) {
            const message = error && error.message ? error.message : String(error);
            if (!disposed) commit({ hostStatus: 'error', hostError: message });
            return { ok: false, error: message };
          } finally {
            hostPromise = null;
          }
        })();
        return hostPromise;
      }

      function handleAudioError() {
        if (disposed || !audio) return;
        if (!currentUrl || !audio.getAttribute('src')) return;
        const track = state.currentIndex >= 0 ? state.playlist[state.currentIndex] : null;
        if (
          track && track.source === 'host' && !currentTranscode
          && state.hostFeatures && state.hostFeatures.transcode
        ) {
          currentTranscode = true;
          const url = urlFor(track, true);
          if (url) {
            currentUrl = url;
            try {
              audio.src = url;
              audio.load();
            } catch {
              // ignore
            }
            commit({ loading: true, error: null, playing: false, stopped: false });
            if (wantPlaying) playAudio();
            return;
          }
        }
        let message = playbackErrorFor(track);
        wantPlaying = false;
        commit({ playing: false, loading: false, stopped: true, error: message });
      }

      function handleEnded() {
        if (disposed) return;
        if (state.repeatOne && state.currentIndex >= 0 && state.currentIndex < state.playlist.length) {
          primeTrack(state.currentIndex, { play: true, restart: true });
          savePosition(true);
          return;
        }
        const target = pickAdjacent(1);
        if (target >= 0) {
          primeTrack(target, { play: true });
        } else {
          wantPlaying = false;
          commit({
            playing: false,
            stopped: true,
            loading: false,
            currentTime: state.duration || state.currentTime,
          });
          savePosition(true);
        }
      }

      function initAudio() {
        if (typeof Audio === 'undefined') return;
        audio = new Audio();
        audio.preload = 'metadata';
        audio.addEventListener('loadedmetadata', () => {
          if (disposed || !audio) return;
          const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
          const patch = { loading: false };
          if (duration > 0) patch.duration = duration;
          commit(patch);
          if (duration > 0) updateCurrentTrackDuration(duration);
          if (pendingSeek !== null) {
            const target = pendingSeek;
            pendingSeek = null;
            const limit = duration > 0 ? Math.max(0, duration - 0.25) : target;
            try {
              audio.currentTime = Math.min(target, limit);
            } catch {
              // ignore
            }
          }
        });
        audio.addEventListener('durationchange', () => {
          if (disposed || !audio) return;
          const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
          if (duration > 0 && Math.abs(duration - state.duration) > 0.25) {
            commit({ duration });
            updateCurrentTrackDuration(duration);
          }
        });
        audio.addEventListener('timeupdate', () => {
          if (disposed || !audio) return;
          const now = Date.now();
          if (now - lastTimeEmit < 80) return;
          lastTimeEmit = now;
          const time = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
          if (Math.abs(time - state.currentTime) < 0.02) return;
          commit({ currentTime: time });
          savePosition(false);
        });
        audio.addEventListener('play', () => {
          if (disposed) return;
          commit({ playing: true, stopped: false, loading: false });
          savePosition(false);
        });
        audio.addEventListener('playing', () => {
          if (disposed) return;
          commit({ playing: true, stopped: false, loading: false, error: null });
        });
        audio.addEventListener('pause', () => {
          if (disposed) return;
          if (!audio.ended) commit({ playing: false });
          savePosition(true);
        });
        audio.addEventListener('waiting', () => {
          if (disposed) return;
          commit({ loading: true });
        });
        audio.addEventListener('stalled', () => {
          if (disposed) return;
          commit({ loading: true });
        });
        audio.addEventListener('canplay', () => {
          if (disposed) return;
          commit({ loading: false });
        });
        audio.addEventListener('seeking', () => {
          if (disposed) return;
          commit({ loading: true });
        });
        audio.addEventListener('seeked', () => {
          if (disposed) return;
          commit({ loading: false });
          savePosition(true);
        });
        audio.addEventListener('ended', handleEnded);
        audio.addEventListener('error', handleAudioError);
        applyAudioSettings();
        setupMediaSession();
        window.addEventListener('pagehide', onPageHide);
        document.addEventListener('visibilitychange', onVisibilityChange);
      }

      function onPageHide() {
        savePosition(true);
        persistNow();
      }

      function onVisibilityChange() {
        if (document.visibilityState === 'hidden') {
          savePosition(true);
          persistNow();
        }
      }

      async function start() {
        if (started || disposed) return;
        started = true;
        initAudio();

        const prefs = readPrefs();
        const prefsHasPlaylist = Boolean(prefs && Array.isArray(prefs.playlist));
        if (prefs) {
          seededHost = prefs.seededHost === true;
          commit(prefsToPatch(prefs));
          applyAudioSettings();
        }

        const storedPlaylist = [];
        if (prefsHasPlaylist) {
          for (const raw of prefs.playlist) {
            const track = sanitizeTrack(raw, raw && raw.source);
            if (track) storedPlaylist.push(track);
          }
        }

        // Load browser-local files from IndexedDB and restore object URLs.
        const records = await loadAllLocalRecords();
        for (const record of records) {
          if (!record || typeof record.id !== 'string' || !record.blob) continue;
          localRecords.set(record.id, record);
          ensureObjectUrl(record.id, record.blob);
        }

        const playlist = [];
        const usedIds = new Set();
        for (const track of storedPlaylist) {
          if (track.source === 'local') {
            const record = localRecords.get(track.id);
            if (!record) continue;
            const resolved = trackFromLocalRecord(record, track);
            if (!resolved) continue;
            playlist.push(resolved);
            usedIds.add(resolved.id);
          } else {
            playlist.push(track);
            usedIds.add(track.id);
          }
        }
        if (!prefsHasPlaylist) {
          for (const record of localRecords.values()) {
            const track = trackFromLocalRecord(record);
            if (!track || usedIds.has(track.id)) continue;
            playlist.push(track);
            usedIds.add(track.id);
          }
        }

        const savedIndex = prefs && Number.isInteger(prefs.currentIndex) ? prefs.currentIndex : -1;
        const initialIndex = savedIndex >= 0 && savedIndex < playlist.length ? savedIndex : -1;
        commit({
          playlist,
          currentIndex: initialIndex,
          selectedIndex: initialIndex,
          ready: true,
        });
        rebuildShuffleOrder(initialIndex);
        if (initialIndex >= 0) {
          const track = playlist[initialIndex];
          const startAt = readPosition(track.id);
          primeTrack(initialIndex, { play: false, startAt });
        }

        // First run: seed the playlist from the host library.
        const shouldSeed = !prefsHasPlaylist;
        const result = await syncHost({ append: shouldSeed, refresh: false });
        if (result.ok) {
          if (shouldSeed && !seededHost) {
            seededHost = true;
            schedulePersist();
          }
        }
      }

      function dispose() {
        if (disposed) return;
        if (persistTimer) {
          clearTimeout(persistTimer);
          persistTimer = null;
        }
        savePosition(true);
        persistNow();
        disposed = true;
        if (noticeTimer) {
          clearTimeout(noticeTimer);
          noticeTimer = null;
        }
        if (typeof window !== 'undefined') {
          window.removeEventListener('pagehide', onPageHide);
        }
        if (typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', onVisibilityChange);
        }
        stopAudioElement();
        if (graph && graph.ctx) {
          try {
            graph.ctx.close();
          } catch {
            // ignore
          }
        }
        graph = null;
        clearMediaSessionHandlers();
        for (const id of Array.from(objectUrls.keys())) revokeObjectUrl(id);
        audio = null;
        listeners.clear();
      }

      const engine = {
        getSnapshot,
        subscribe,
        start,
        dispose,
        ensureDuration,

        getAnalyser() {
          return graph ? graph.analyser : null;
        },

        play() {
          if (disposed) return;
          if (state.currentIndex < 0) {
            if (state.playlist.length > 0) engine.selectTrack(0, { play: true });
            return;
          }
          if (!audio) return;
          commit({ stopped: false, error: null });
          if (!currentUrl) {
            primeTrack(state.currentIndex, { play: true });
          } else {
            playAudio();
          }
        },

        pause() {
          if (!audio) return;
          wantPlaying = false;
          try {
            audio.pause();
          } catch {
            // ignore
          }
          commit({ playing: false, stopped: false });
          savePosition(true);
        },

        stop() {
          if (!audio) return;
          wantPlaying = false;
          try {
            audio.pause();
            audio.currentTime = 0;
          } catch {
            // ignore
          }
          pendingSeek = null;
          commit({ playing: false, stopped: true, loading: false, currentTime: 0 });
          savePosition(true);
        },

        togglePlay() {
          if (state.playing) engine.pause();
          else engine.play();
        },

        next() {
          const target = pickAdjacent(1);
          if (target < 0) return;
          primeTrack(target, { play: true });
          savePosition(true);
          schedulePersist();
        },

        prev() {
          const target = pickAdjacent(-1);
          if (target < 0) return;
          const restart = target === state.currentIndex;
          primeTrack(target, { play: true, restart });
          savePosition(true);
          schedulePersist();
        },

        seek(seconds) {
          if (!audio || state.currentIndex < 0) return;
          const duration = state.duration > 0 ? state.duration : (Number.isFinite(audio.duration) ? audio.duration : 0);
          const target = clamp(seconds, 0, duration > 0 ? duration : Number.MAX_SAFE_INTEGER);
          try {
            audio.currentTime = target;
          } catch {
            // ignore
          }
          commit({ currentTime: target, error: null });
          savePosition(true);
        },

        setVolume(value) {
          const volume = clamp(value, 0, 1);
          commit({ volume });
          applyAudioSettings();
          schedulePersist();
        },

        setBalance(value) {
          let balance = clamp(value, -1, 1);
          // Small float/pointer offsets around the centre must read as C
          // instead of L0/R0.
          if (Math.abs(balance) < 0.015) balance = 0;
          commit({ balance });
          applyAudioSettings();
          schedulePersist();
        },

        toggleShuffle() {
          const shuffle = !state.shuffle;
          commit({ shuffle });
          if (shuffle) rebuildShuffleOrder(state.currentIndex);
          else shuffleOrder = [];
          schedulePersist();
        },

        toggleRepeat() {
          const repeat = !state.repeat;
          commit({ repeat, repeatOne: repeat ? false : state.repeatOne });
          schedulePersist();
        },

        toggleRepeatOne() {
          const repeatOne = !state.repeatOne;
          commit({ repeatOne, repeat: repeatOne ? false : state.repeat });
          schedulePersist();
        },

        toggleEqEnabled() {
          commit({ eqEnabled: !state.eqEnabled });
          applyAudioSettings();
          schedulePersist();
        },

        toggleEqPanel() {
          commit({ eqOpen: !state.eqOpen });
          schedulePersist();
        },

        togglePlaylist() {
          commit({ playlistOpen: !state.playlistOpen });
          schedulePersist();
        },

        toggleMinimized() {
          commit({ minimized: !state.minimized });
          schedulePersist();
        },

        setEqBand(index, value) {
          if (index < 0 || index >= EQ_FREQUENCIES.length) return;
          const gains = state.eqGains.slice();
          gains[index] = clamp(value, -12, 12);
          commit({ eqGains: gains, eqEnabled: true, eqPreset: '' });
          applyAudioSettings();
          schedulePersist();
        },

        setPreamp(value) {
          commit({ preamp: clamp(value, -12, 12), eqEnabled: true, eqPreset: '' });
          applyAudioSettings();
          schedulePersist();
        },

        applyEqPreset(id) {
          const preset = EQ_PRESETS.find((item) => item.id === id);
          if (!preset) return;
          commit({
            eqPreset: preset.id,
            eqGains: preset.gains.slice(),
            preamp: preset.preamp,
            eqEnabled: true,
          });
          applyAudioSettings();
          schedulePersist();
        },

        resetEq() {
          commit({ eqGains: EQ_FREQUENCIES.map(() => 0), preamp: 0, eqPreset: '' });
          applyAudioSettings();
          schedulePersist();
        },

        setSelected(index) {
          const length = state.playlist.length;
          const selected = length === 0 ? -1 : clamp(Math.round(index), 0, length - 1);
          commit({ selectedIndex: selected });
        },

        selectTrack(index, options = {}) {
          if (index < 0 || index >= state.playlist.length) return;
          rotateShuffleTo(index);
          primeTrack(index, { play: options.play !== false });
          schedulePersist();
        },

        removeTrack(index) {
          if (index < 0 || index >= state.playlist.length) return;
          const removed = state.playlist[index];
          if (removed.source === 'local') {
            localRecords.delete(removed.id);
            deleteLocalRecord(removed.id);
            revokeObjectUrl(removed.id);
          }
          const wasCurrent = index === state.currentIndex;
          const playlist = state.playlist.filter((_, position) => position !== index);
          let currentIndex = state.currentIndex;
          if (wasCurrent) {
            stopAudioElement();
            updateMediaSession(null);
            currentIndex = -1;
          } else if (index < state.currentIndex) {
            currentIndex -= 1;
          }
          let selectedIndex = state.selectedIndex;
          if (selectedIndex === index) selectedIndex = playlist.length ? Math.min(index, playlist.length - 1) : -1;
          else if (selectedIndex > index) selectedIndex -= 1;
          const patch = { playlist, currentIndex, selectedIndex };
          if (wasCurrent) {
            Object.assign(patch, { currentTime: 0, duration: 0, playing: false, stopped: true, loading: false, error: null });
          }
          commit(patch);
          rebuildShuffleOrder(currentIndex);
          schedulePersist();
        },

        removeSelected() {
          if (state.selectedIndex >= 0) engine.removeTrack(state.selectedIndex);
        },

        clearPlaylist() {
          stopAudioElement();
          updateMediaSession(null);
          localRecords.clear();
          clearLocalRecords();
          for (const id of Array.from(objectUrls.keys())) revokeObjectUrl(id);
          commit({
            playlist: [],
            currentIndex: -1,
            selectedIndex: -1,
            currentTime: 0,
            duration: 0,
            playing: false,
            stopped: true,
            loading: false,
            error: null,
            notice: null,
          });
          shuffleOrder = [];
          schedulePersist();
        },

        addTracks(tracks, options = {}) {
          if (!Array.isArray(tracks) || tracks.length === 0) return 0;
          const existing = new Set(state.playlist.map((track) => track.id));
          const added = [];
          for (const raw of tracks) {
            const track = sanitizeTrack(raw, raw && raw.source);
            if (!track || existing.has(track.id)) continue;
            existing.add(track.id);
            added.push(track);
          }
          if (added.length === 0) return 0;
          const firstAddedIndex = state.playlist.length;
          const playlist = state.playlist.concat(added);
          const shouldPrime = state.currentIndex < 0;
          const patch = { playlist };
          if (shouldPrime) {
            patch.currentIndex = firstAddedIndex;
            patch.selectedIndex = firstAddedIndex;
          }
          commit(patch);
          rebuildShuffleOrder(state.currentIndex);
          if (shouldPrime) primeTrack(firstAddedIndex, { play: options.playFirst === true });
          schedulePersist();
          return added.length;
        },

        async addLocalFiles(fileList) {
          const files = Array.from(fileList || []).filter(isAudioFile);
          if (files.length === 0) {
            setNotice(T.noAudioFiles, 'warn');
            return 0;
          }
          const addedTracks = [];
          for (const file of files) {
            const id = makeLocalId();
            const fileName = str(file.name, 800) || 'audio';
            const parsed = parseTrackName(fileName);
            const ext = extOf(fileName) || MIME_EXT[file.type] || '';
            const record = {
              id,
              fileName,
              name: fileName,
              size: Number(file.size) || 0,
              type: file.type || '',
              lastModified: Number(file.lastModified) || 0,
              ext,
              title: parsed.title,
              artist: parsed.artist,
              album: '',
              track: parsed.track,
              genre: '',
              duration: 0,
              blob: file,
            };
            await saveLocalRecord(record);
            localRecords.set(id, record);
            ensureObjectUrl(id, file);
            const track = trackFromLocalRecord(record);
            if (track) addedTracks.push(track);
          }
          if (addedTracks.length === 0) return 0;
          const count = engine.addTracks(addedTracks, { playFirst: state.currentIndex < 0 });
          if (count > 0) setNotice(T.addedLocal.replace('{n}', String(count)), 'info');
          for (const track of addedTracks) engine.ensureDuration(track.id);
          return count;
        },

        async refreshHost() {
          const result = await syncHost({ append: true, refresh: true });
          if (!result.ok) {
            setNotice(T.libFailed.replace('{msg}', result.error || ''), 'error');
            return result;
          }
          if (result.added > 0) {
            if (!seededHost) {
              seededHost = true;
              schedulePersist();
            }
            setNotice(T.libAdded.replace('{n}', String(result.added)), 'info');
          } else if (result.count === 0) {
            setNotice(T.libEmpty, 'warn');
          } else {
            setNotice(T.libNoNew, 'info');
          }
          return result;
        },

        async useLibraryDirectory(path) {
          if (!path) return { ok: false };
          try {
            const response = await fetch(`${API}/library-directory`, {
              method: 'POST',
              credentials: 'same-origin',
              headers: { accept: 'application/json', 'content-type': 'application/json' },
              body: JSON.stringify({ path }),
            });
            const data = await response.json().catch(() => null);
            if (!response.ok || !data || data.ok !== true) {
              const message = data && (data.message || data.error) ? (data.message || data.error) : `HTTP ${response.status}`;
              throw new Error(message);
            }
          } catch (error) {
            const message = error && error.message ? error.message : String(error);
            setNotice(T.libDirFailed.replace('{msg}', message), 'error');
            return { ok: false, error: message };
          }
          return engine.refreshHost();
        },

        notify(text, tone = 'info') {
          setNotice(text, tone);
        },
      };

      return engine;
    }

    // ---------------------------------------------------------------------
    // Icons
    // ---------------------------------------------------------------------

    function IconBrand() {
      return h('svg', { viewBox: '0 0 16 16', width: 12, height: 12, 'aria-hidden': 'true' },
        h('rect', { x: 1.6, y: 9.2, width: 2.6, height: 4.8, rx: 0.4, fill: '#ffd34d' }),
        h('rect', { x: 6.7, y: 3, width: 2.6, height: 11, rx: 0.4, fill: '#68f58f' }),
        h('rect', { x: 11.8, y: 6.4, width: 2.6, height: 7.6, rx: 0.4, fill: '#2bf274' }));
    }

    function IconPrev() {
      return h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true', fill: 'currentColor' },
        h('rect', { x: 2, y: 3, width: 2, height: 10 }),
        h('path', { d: 'M14 3v10L6 8 14 3Z' }));
    }

    function IconPlay() {
      return h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true', fill: 'currentColor' },
        h('path', { d: 'M4 2.5v11L14 8 4 2.5Z' }));
    }

    function IconPause() {
      return h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true', fill: 'currentColor' },
        h('rect', { x: 3.5, y: 2.5, width: 3, height: 11 }),
        h('rect', { x: 9.5, y: 2.5, width: 3, height: 11 }));
    }

    function IconStop() {
      return h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true', fill: 'currentColor' },
        h('rect', { x: 3.5, y: 3.5, width: 9, height: 9 }));
    }

    function IconNext() {
      return h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true', fill: 'currentColor' },
        h('rect', { x: 12, y: 3, width: 2, height: 10 }),
        h('path', { d: 'M2 3v10l8-5-8-5Z' }));
    }

    function IconEject() {
      return h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true', fill: 'currentColor' },
        h('path', { d: 'M8 3 13 9H3l5-6Z' }),
        h('rect', { x: 3, y: 10.5, width: 10, height: 1.8 }));
    }

    // ---------------------------------------------------------------------
    // Retro classic slider (pointer + keyboard accessible)
    // ---------------------------------------------------------------------

    function Slider(props) {
      const {
        orientation = 'horizontal',
        value = 0,
        min = 0,
        max = 1,
        step = 0,
        onChange,
        ariaLabel,
        title,
        disabled = false,
        bipolar = false,
        fill = true,
        format,
        className = '',
      } = props;
      const rootRef = React.useRef(null);
      const trackRef = React.useRef(null);
      const draggingRef = React.useRef(false);
      const range = max - min;
      const normalized = range === 0 ? 0 : clamp((Number(value) - min) / range, 0, 1);

      const valueAt = (clientX, clientY) => {
        const track = trackRef.current;
        if (!track || range === 0) return min;
        const rect = track.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return Number(value);
        let ratio;
        if (orientation === 'vertical') ratio = 1 - (clientY - rect.top) / rect.height;
        else ratio = (clientX - rect.left) / rect.width;
        ratio = clamp(ratio, 0, 1);
        let next = min + ratio * range;
        if (step > 0) next = Math.round((next - min) / step) * step + min;
        return clamp(next, min, max);
      };

      const emit = (next, final) => {
        if (typeof onChange === 'function') onChange(next, { final });
      };

      const onPointerDown = (event) => {
        if (disabled) return;
        if (event.button !== undefined && event.button !== 0) return;
        event.preventDefault();
        draggingRef.current = true;
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // ignore
        }
        emit(valueAt(event.clientX, event.clientY), false);
      };

      const onPointerMove = (event) => {
        if (!draggingRef.current || disabled) return;
        event.preventDefault();
        emit(valueAt(event.clientX, event.clientY), false);
      };

      const endDrag = (event) => {
        if (!draggingRef.current) return;
        draggingRef.current = false;
        try {
          event.currentTarget.releasePointerCapture(event.pointerId);
        } catch {
          // ignore
        }
        emit(valueAt(event.clientX, event.clientY), true);
      };

      const onKeyDown = (event) => {
        if (disabled || range === 0) return;
        const baseStep = step > 0 ? step : range / 100;
        let next = Number(value);
        if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next += baseStep;
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next -= baseStep;
        else if (event.key === 'PageUp') next += baseStep * 10;
        else if (event.key === 'PageDown') next -= baseStep * 10;
        else if (event.key === 'Home') next = min;
        else if (event.key === 'End') next = max;
        else return;
        event.preventDefault();
        if (step > 0) next = Math.round((next - min) / step) * step + min;
        emit(clamp(next, min, max), true);
      };

      const fillStyle = {};
      if (orientation === 'horizontal') {
        if (bipolar) {
          fillStyle.left = `${Math.min(normalized, 0.5) * 100}%`;
          fillStyle.width = `${Math.abs(normalized - 0.5) * 100}%`;
        } else {
          fillStyle.left = '0%';
          fillStyle.width = `${normalized * 100}%`;
        }
      } else {
        fillStyle.bottom = '0%';
        fillStyle.height = `${normalized * 100}%`;
      }
      const thumbStyle = orientation === 'vertical'
        ? { top: `${(1 - normalized) * 100}%` }
        : { left: `${normalized * 100}%` };
      const valueText = typeof format === 'function' ? format(Number(value)) : undefined;

      return h('div', {
        ref: rootRef,
        className: `dmp-slider ${orientation === 'vertical' ? 'dmp-vslider' : 'dmp-hslider'}${disabled ? ' is-disabled' : ''}${className ? ` ${className}` : ''}`,
        role: 'slider',
        tabIndex: disabled ? -1 : 0,
        'aria-label': ariaLabel,
        'aria-valuemin': min,
        'aria-valuemax': max,
        'aria-valuenow': Number(value),
        'aria-valuetext': valueText,
        'aria-orientation': orientation,
        'aria-disabled': disabled || undefined,
        title,
        onPointerDown,
        onPointerMove,
        onPointerUp: endDrag,
        onPointerCancel: endDrag,
        onKeyDown,
      },
      h('div', {
        ref: trackRef,
        className: `dmp-slider-track${bipolar ? ` is-bipolar-${orientation}` : ''}`,
      },
      fill ? h('div', { className: 'dmp-slider-fill', style: fillStyle }) : null,
      h('div', { className: 'dmp-slider-thumb', style: thumbStyle })));
    }

    // ---------------------------------------------------------------------
    // Marquee LCD text
    // ---------------------------------------------------------------------

    function Marquee({ text, active, error }) {
      const boxRef = React.useRef(null);
      const measureRef = React.useRef(null);
      const [metrics, setMetrics] = React.useState({ overflow: false, distance: 0, duration: 8 });
      const displayText = String(text || '');

      React.useEffect(() => {
        const measure = () => {
          const box = boxRef.current;
          const sample = measureRef.current;
          if (!box || !sample) return;
          const boxWidth = box.clientWidth;
          const textWidth = sample.getBoundingClientRect().width;
          if (textWidth > boxWidth + 1 && boxWidth > 0) {
            const distance = Math.ceil(textWidth + 28);
            const duration = Math.max(6, Math.min(60, distance / 26));
            setMetrics((previous) => {
              if (previous.overflow && Math.abs(previous.distance - distance) <= 1 && Math.abs(previous.duration - duration) < 0.2) {
                return previous;
              }
              return { overflow: true, distance, duration };
            });
          } else {
            setMetrics((previous) => (previous.overflow ? { overflow: false, distance: 0, duration: 8 } : previous));
          }
        };
        measure();
        let observer;
        if (typeof ResizeObserver !== 'undefined' && boxRef.current) {
          observer = new ResizeObserver(measure);
          observer.observe(boxRef.current);
        }
        return () => {
          if (observer) observer.disconnect();
        };
      }, [displayText]);

      const children = [];
      children.push(h('span', {
        key: 'measure',
        ref: measureRef,
        className: 'dmp-marquee-measure',
        'aria-hidden': 'true',
      }, displayText));
      if (metrics.overflow) {
        children.push(h('div', {
          key: 'scroll',
          className: 'dmp-marquee-inner',
          style: {
            animationDuration: `${metrics.duration}s`,
            animationPlayState: active ? 'running' : 'paused',
            '--dmp-marquee-distance': `-${metrics.distance}px`,
          },
        },
        h('span', { className: 'dmp-marquee-text' }, displayText),
        h('span', { className: 'dmp-marquee-text', 'aria-hidden': 'true' }, displayText)));
      } else {
        children.push(h('span', { key: 'static', className: 'dmp-marquee-text-static' }, displayText));
      }
      return h('div', {
        ref: boxRef,
        className: `dmp-marquee${error ? ' is-error' : ''}`,
        title: displayText,
      }, children);
    }

    // ---------------------------------------------------------------------
    // LCD spectrum visualizer
    // ---------------------------------------------------------------------

    function Visualizer({ engine }) {
      const canvasRef = React.useRef(null);
      const sizeRef = React.useRef({ width: 0, height: 0 });
      const levelsRef = React.useRef([]);
      const peaksRef = React.useRef([]);
      const dataRef = React.useRef(null);

      React.useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return undefined;
        let observer;
        const resize = () => {
          const rect = canvas.getBoundingClientRect();
          const cssWidth = Math.max(1, rect.width);
          const cssHeight = Math.max(1, rect.height);
          const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
          const width = Math.max(1, Math.round(cssWidth * dpr));
          const height = Math.max(1, Math.round(cssHeight * dpr));
          if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
          }
          sizeRef.current = { width: cssWidth, height: cssHeight };
        };
        resize();
        if (typeof ResizeObserver !== 'undefined') {
          observer = new ResizeObserver(resize);
          observer.observe(canvas);
        }
        const ctx = canvas.getContext('2d');
        let frame = 0;
        let raf = 0;
        const draw = () => {
          raf = requestAnimationFrame(draw);
          if (!ctx) return;
          const { width: cssWidth, height: cssHeight } = sizeRef.current;
          const width = canvas.width;
          const height = canvas.height;
          if (width <= 0 || height <= 0) return;
          ctx.clearRect(0, 0, width, height);
          ctx.imageSmoothingEnabled = false;
          const barCount = Math.max(8, Math.min(40, Math.floor(cssWidth / 4)));
          if (levelsRef.current.length !== barCount) {
            levelsRef.current = new Array(barCount).fill(0);
            peaksRef.current = new Array(barCount).fill(0);
          }
          const levels = levelsRef.current;
          const peaks = peaksRef.current;
          let data = null;
          const analyser = engine.getAnalyser ? engine.getAnalyser() : null;
          if (analyser) {
            if (!dataRef.current || dataRef.current.length !== analyser.frequencyBinCount) {
              dataRef.current = new Uint8Array(analyser.frequencyBinCount);
            }
            analyser.getByteFrequencyData(dataRef.current);
            data = dataRef.current;
          }
          const usable = data ? Math.max(8, Math.floor(data.length * 0.72)) : 0;
          const barWidth = width / barCount;
          const segment = Math.max(2, Math.round(height / 14));
          ctx.fillStyle = 'rgba(43, 242, 116, 0.14)';
          ctx.fillRect(0, height - 1, width, 1);
          for (let i = 0; i < barCount; i += 1) {
            let target = 0;
            if (data && usable > 0) {
              const start = Math.floor((i / barCount) * usable);
              const end = Math.max(start + 1, Math.floor(((i + 1) / barCount) * usable));
              let sum = 0;
              let count = 0;
              for (let j = start; j < end && j < data.length; j += 1) {
                sum += data[j];
                count += 1;
              }
              target = count > 0 ? Math.pow(sum / count / 255, 0.82) : 0;
            }
            const previous = levels[i] || 0;
            const level = target > previous ? target : previous * 0.88;
            levels[i] = level < 0.015 ? 0 : level;
            const previousPeak = peaks[i] || 0;
            const peak = Math.max(levels[i], previousPeak - 0.022);
            peaks[i] = peak < 0.02 ? 0 : peak;
            const barHeight = Math.max(1, Math.round(levels[i] * (height - 2)));
            const x = Math.round(i * barWidth + barWidth * 0.22);
            const bw = Math.max(1, Math.floor(barWidth * 0.56));
            const top = height - barHeight;
            for (let y = height - 1; y >= top; y -= segment) {
              const blockHeight = Math.min(segment - 1, y - top + 1, y + 1);
              if (blockHeight <= 0) break;
              const ratio = (height - y) / height;
              ctx.fillStyle = ratio > 0.78 ? '#a8ff62' : ratio > 0.45 ? '#2bf274' : '#18b95b';
              ctx.fillRect(x, y - blockHeight + 1, bw, blockHeight);
            }
            if (peak > 0.02) {
              const peakY = Math.max(0, height - Math.round(peak * (height - 2)) - 1);
              ctx.fillStyle = '#e3ffab';
              ctx.fillRect(x, peakY, bw, 1);
            }
          }
          frame += 1;
        };
        raf = requestAnimationFrame(draw);
        return () => {
          cancelAnimationFrame(raf);
          if (observer) observer.disconnect();
        };
      }, [engine]);

      return h('canvas', { ref: canvasRef, className: 'dmp-vis', 'aria-hidden': 'true' });
    }

    // ---------------------------------------------------------------------
    // Equalizer window
    // ---------------------------------------------------------------------

    function EqPanel({ engine, state, T }) {
      const formatDb = (value) => `${Number(value) > 0 ? '+' : ''}${Number(value).toFixed(0)}`;
      const columns = [];
      columns.push(h('div', { className: 'dmp-eq-col', key: 'pre' },
        h(Slider, {
          orientation: 'vertical',
          value: state.preamp,
          min: -12,
          max: 12,
          step: 1,
          bipolar: true,
          fill: false,
          ariaLabel: T.eqPreampTitle.replace('{value}', formatDb(state.preamp)),
          title: T.eqPreampTitle.replace('{value}', formatDb(state.preamp)),
          format: formatDb,
          onChange: (value) => engine.setPreamp(Math.round(value)),
        }),
        h('span', { className: 'dmp-eq-label' }, T.eqPreamp)));
      EQ_FREQUENCIES.forEach((frequency, index) => {
        const value = state.eqGains[index] || 0;
        const title = T.eqBandTitle.replace('{label}', EQ_LABELS[index]).replace('{value}', formatDb(value));
        columns.push(h('div', { className: 'dmp-eq-col', key: `band-${frequency}` },
          h(Slider, {
            orientation: 'vertical',
            value,
            min: -12,
            max: 12,
            step: 1,
            bipolar: true,
            fill: false,
            ariaLabel: title,
            title,
            format: formatDb,
            onChange: (next) => engine.setEqBand(index, Math.round(next)),
          }),
          h('span', { className: 'dmp-eq-label' }, EQ_LABELS[index])));
      });
      return h('div', { className: 'dmp-window dmp-eq-window', 'aria-label': T.eq },
        h('div', { className: 'dmp-titlebar dmp-titlebar-sm' },
          h(IconBrand),
          h('span', { className: 'dmp-title' }, T.eqTitle),
          h('span', { className: 'dmp-title-spacer' }),
          h('button', {
            type: 'button',
            className: 'dmp-title-button',
            onClick: () => engine.toggleEqPanel(),
            'aria-label': T.closeEq,
            title: T.closeEq,
          }, '×')),
        h('div', { className: 'dmp-eq-body' },
          h('div', { className: 'dmp-eq-bands' }, columns),
          h('div', { className: 'dmp-eq-actions' },
            h('span', { className: 'dmp-eq-preset-wrap' },
              h('select', {
                className: 'dmp-eq-preset',
                value: state.eqPreset || '',
                'aria-label': T.presetLabel,
                title: T.presetLabel,
                onChange: (event) => {
                  const id = event.target.value;
                  if (id) engine.applyEqPreset(id);
                },
              },
              h('option', { value: '' }, T.presetLabel),
              EQ_PRESETS.map((preset) => h('option', { key: preset.id, value: preset.id }, T[preset.labelKey]))),
              h('span', { className: 'dmp-eq-caret', 'aria-hidden': 'true' }, '▾')),
            h('button', {
              type: 'button',
              className: `dmp-toggle${state.eqEnabled ? ' is-on' : ''}`,
              'aria-pressed': state.eqEnabled,
              onClick: () => engine.toggleEqEnabled(),
              title: T.eq,
            }, h('span', { className: 'dmp-led' }), state.eqEnabled ? T.eqOn : T.eqOff),
            h('button', {
              type: 'button',
              className: 'dmp-toggle',
              onClick: () => engine.resetEq(),
              title: T.eqReset,
            }, T.eqReset))));
    }

    // ---------------------------------------------------------------------
    // Playlist editor (virtualized rows)
    // ---------------------------------------------------------------------

    const PLAYLIST_ROW_HEIGHT = 18;
    const PLAYLIST_MAX_VIEW_HEIGHT = 162;
    const PLAYLIST_MIN_VIEW_HEIGHT = 54;

    function PlaylistPanel({ engine, state, T, onPickFiles, onPickLibrary }) {
      const listRef = React.useRef(null);
      const [scrollTop, setScrollTop] = React.useState(0);
      const playlist = state.playlist;
      const length = playlist.length;
      const viewHeight = length === 0
        ? PLAYLIST_MIN_VIEW_HEIGHT
        : Math.min(PLAYLIST_MAX_VIEW_HEIGHT, Math.max(PLAYLIST_ROW_HEIGHT * 2, length * PLAYLIST_ROW_HEIGHT));
      const overscan = 4;
      const start = Math.max(0, Math.floor(scrollTop / PLAYLIST_ROW_HEIGHT) - overscan);
      const end = Math.min(length, Math.ceil((scrollTop + viewHeight) / PLAYLIST_ROW_HEIGHT) + overscan);

      React.useEffect(() => {
        const list = listRef.current;
        if (!list) return;
        const index = state.selectedIndex >= 0 ? state.selectedIndex : state.currentIndex;
        if (index < 0 || length === 0) return;
        const top = index * PLAYLIST_ROW_HEIGHT;
        const viewTop = list.scrollTop;
        const viewBottom = viewTop + list.clientHeight;
        if (top < viewTop) {
          list.scrollTop = Math.max(0, top - PLAYLIST_ROW_HEIGHT);
        } else if (top + PLAYLIST_ROW_HEIGHT > viewBottom) {
          list.scrollTop = Math.max(0, top - list.clientHeight + PLAYLIST_ROW_HEIGHT * 2);
        }
      }, [state.selectedIndex, state.currentIndex, length]);

      React.useEffect(() => {
        if (!engine.ensureDuration) return;
        for (let index = start; index < end; index += 1) {
          const track = playlist[index];
          if (track && !(track.duration > 0)) engine.ensureDuration(track.id);
        }
      }, [engine, start, end, playlist]);

      const onKeyDown = (event) => {
        if (length === 0) return;
        const current = state.selectedIndex;
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          engine.setSelected(current < 0 ? 0 : Math.min(length - 1, current + 1));
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          engine.setSelected(current < 0 ? length - 1 : Math.max(0, current - 1));
        } else if (event.key === 'PageDown') {
          event.preventDefault();
          engine.setSelected(current < 0 ? 0 : Math.min(length - 1, current + 10));
        } else if (event.key === 'PageUp') {
          event.preventDefault();
          engine.setSelected(current < 0 ? length - 1 : Math.max(0, current - 10));
        } else if (event.key === 'Home') {
          event.preventDefault();
          engine.setSelected(0);
        } else if (event.key === 'End') {
          event.preventDefault();
          engine.setSelected(length - 1);
        } else if (event.key === 'Enter') {
          event.preventDefault();
          if (current >= 0) engine.selectTrack(current, { play: true });
        } else if (event.key === 'Delete' || event.key === 'Backspace') {
          event.preventDefault();
          engine.removeSelected();
        }
      };

      const rows = [];
      for (let index = start; index < end; index += 1) {
        const track = playlist[index];
        const isCurrent = index === state.currentIndex;
        const isSelected = index === state.selectedIndex;
        const className = `dmp-pl-row${isCurrent ? ' is-current' : ''}${isSelected ? ' is-selected' : ''}`;
        rows.push(h('div', {
          key: `${track.id}:${index}`,
          className,
          role: 'option',
          'aria-selected': isSelected || isCurrent ? true : undefined,
          title: joinTrackName(track),
          onClick: () => engine.selectTrack(index, { play: true }),
        },
        h('span', { className: 'dmp-pl-num' }, String(index + 1).padStart(2, '0')),
        h('span', { className: 'dmp-pl-title' },
          track.artist ? h('span', { className: 'dmp-pl-artist' }, `${track.artist} - `) : null,
          track.title || track.fileName || 'Unknown'),
        h('span', { className: 'dmp-pl-dur' }, formatDuration(track.duration))));
      }

      const emptyLines = T.emptyPlaylist.split('\n');
      const listContent = length === 0
        ? h('div', { className: 'dmp-pl-empty' }, emptyLines.map((line, index) => h('div', { key: `line-${index}` }, line)))
        : h('div', {
          className: 'dmp-pl-inner',
          style: {
            paddingTop: start * PLAYLIST_ROW_HEIGHT,
            paddingBottom: Math.max(0, (length - end) * PLAYLIST_ROW_HEIGHT),
          },
        }, rows);

      const notice = state.notice;
      const leftStatus = notice ? notice.text : T.tracksCount.replace('{n}', String(length));
      const rightStatus = state.hostStatus === 'error'
        ? T.libError
        : state.hostStatus === 'loading'
          ? T.libSyncing
          : T.libReady.replace('{n}', String(state.hostCount));

      return h('div', { className: 'dmp-window dmp-playlist-window', 'aria-label': T.playlist },
        h('div', { className: 'dmp-titlebar dmp-titlebar-sm' },
          h(IconBrand),
          h('span', { className: 'dmp-title' }, T.playlistTitle),
          h('span', { className: 'dmp-title-note' }, T.tracksCount.replace('{n}', String(length))),
          h('span', { className: 'dmp-title-spacer' }),
          h('button', {
            type: 'button',
            className: 'dmp-title-button',
            onClick: () => engine.togglePlaylist(),
            'aria-label': T.closePlaylist,
            title: T.closePlaylist,
          }, '×')),
        h('div', { className: 'dmp-pl-toolbar' },
          h('button', { type: 'button', className: 'dmp-pl-tool', onClick: onPickFiles, title: T.addFiles }, T.addShort),
          h('button', {
            type: 'button',
            className: `dmp-pl-tool${state.hostStatus === 'error' ? ' is-error' : ''}`,
            onClick: onPickLibrary,
            disabled: state.hostStatus === 'loading',
            title: `${T.addLibrary} (${state.hostCount})`,
          }, state.hostStatus === 'loading' ? T.libSyncing : state.hostStatus === 'error' ? T.libError : T.libShort),
          h('button', {
            type: 'button',
            className: 'dmp-pl-tool',
            onClick: () => engine.removeSelected(),
            disabled: state.selectedIndex < 0,
            title: T.removeSelected,
          }, T.removeShort),
          h('button', {
            type: 'button',
            className: 'dmp-pl-tool',
            onClick: () => engine.clearPlaylist(),
            disabled: length === 0,
            title: T.clearPlaylist,
          }, T.clearShort)),
        h('div', {
          ref: listRef,
          className: 'dmp-pl-view',
          role: 'listbox',
          'aria-label': T.playlist,
          tabIndex: length > 0 ? 0 : -1,
          style: { height: `${viewHeight}px` },
          onScroll: (event) => setScrollTop(event.currentTarget.scrollTop),
          onKeyDown,
        }, listContent),
        h('div', { className: 'dmp-pl-status' },
          h('span', { className: notice && notice.tone === 'error' ? 'is-error' : undefined, title: notice ? notice.text : undefined }, leftStatus),
          h('span', {
            className: state.hostStatus === 'error' ? 'is-error' : undefined,
            title: state.hostError || undefined,
          }, rightStatus)));
    }

    // ---------------------------------------------------------------------
    // Conversation approval card (reuses DSH's built-in approval UI)
    // The request is published into the current Session's composer as a
    // pending interaction; the composer entry below renders DSH's own
    // `conversation.approval.card` factory, matching the out-of-workspace
    // authorization prompt. Allowing once is remembered in localStorage.
    // ---------------------------------------------------------------------

    let nextMusicAuthKey = 0;

    class PendingMusicAuth {
      constructor(sessionId, data) {
        this.sessionId = sessionId;
        this.kind = 'music-auth';
        this.key = `music-auth:${++nextMusicAuthKey}`;
        this.action = data.action;
        this.title = data.title;
        this.description = data.description;
        this.allowLabel = data.allowLabel;
        this._completion = Promise.withResolvers();
        this.result = this._completion.promise;
        this._settled = false;
        this._delegated = Symbol('music-auth-delegated');
      }

      get answerable() {
        return !this._settled;
      }

      answer(outcome) {
        if (this._settled) return Promise.resolve();
        this._settled = true;
        this._completion.resolve(outcome);
        return Promise.resolve();
      }

      delegate() {
        if (this._settled) return;
        this._settled = true;
        this._completion.reject(this._delegated);
      }

      isDelegation(reason) {
        return reason === this._delegated;
      }

      abort(reason) {
        if (this._settled) return;
        this._settled = true;
        this._completion.reject(reason);
      }
    }

    function MusicAuthComposerEntry(props) {
      const pending = props.matched;
      if (!pending || typeof props.renderFactorySlot !== 'function') return null;
      return props.renderFactorySlot('conversation.approval.card', {
        requestKey: pending.key,
        title: pending.title,
        description: pending.description,
        allowLabel: pending.allowLabel,
        canAnswer: () => pending.answerable,
        onAllow: () => pending.answer('allowed'),
        onReject: () => pending.answer('rejected'),
      });
    }

    // ---------------------------------------------------------------------
    // Minimized player: title, seek bar, prev / play-pause / next, restore
    // ---------------------------------------------------------------------

    function MinimizedPlayer({ engine, state, T, seekValue, duration, onSeekChange }) {
      const track = state.currentIndex >= 0 ? state.playlist[state.currentIndex] : null;
      const length = state.playlist.length;
      const displayText = state.error
        ? state.error
        : track
          ? joinTrackName(track)
          : (length > 0 ? T.idleMarquee : T.emptyMarquee);
      const playing = state.playing;
      return h('section', { className: 'dmp-window dmp-mini-window', 'aria-label': 'DSH Music Plus' },
        h('div', { className: 'dmp-mini-row' },
          h('div', { className: 'dmp-mini-title' },
            h(Marquee, { text: displayText, active: playing, error: Boolean(state.error) })),
          h('button', {
            type: 'button',
            className: 'dmp-mini-restore',
            onClick: () => engine.toggleMinimized(),
            'aria-label': T.restore,
            title: T.restore,
          }, T.restore)),
        h('div', { className: 'dmp-mini-seek' },
          h(Slider, {
            orientation: 'horizontal',
            value: seekValue,
            min: 0,
            max: duration > 0 ? duration : 1,
            disabled: duration <= 0,
            ariaLabel: T.seek,
            title: T.seek,
            onChange: onSeekChange,
            format: formatTime,
          })),
        h('div', { className: 'dmp-mini-controls' },
          h('button', {
            type: 'button',
            className: 'dmp-btn',
            onClick: () => engine.prev(),
            'aria-label': T.prev,
            title: T.prev,
          }, h(IconPrev)),
          h('button', {
            type: 'button',
            className: `dmp-btn${playing ? ' is-lit' : ''}`,
            onClick: () => engine.togglePlay(),
            'aria-label': playing ? T.pause : T.play,
            title: playing ? T.pause : T.play,
          }, playing ? h(IconPause) : h(IconPlay)),
          h('button', {
            type: 'button',
            className: 'dmp-btn',
            onClick: () => engine.next(),
            'aria-label': T.next,
            title: T.next,
          }, h(IconNext))));
    }

    // ---------------------------------------------------------------------
    // Main expanded player
    // ---------------------------------------------------------------------

    function WidePlayer({ engine, state, T, getUiWorkspace, renderFactorySlot, requestAuthorization }) {
      const fileInputRef = React.useRef(null);
      const [seekDrag, setSeekDrag] = React.useState(null);
      const [dragOver, setDragOver] = React.useState(false);
      const [folderPickerOpen, setFolderPickerOpen] = React.useState(false);
      const [inlineAuth, setInlineAuth] = React.useState(null);
      const uiWorkspace = typeof getUiWorkspace === 'function' ? getUiWorkspace() : undefined;

      const track = state.currentIndex >= 0 ? state.playlist[state.currentIndex] : null;
      const length = state.playlist.length;
      const displayText = state.error
        ? state.error
        : track
          ? joinTrackName(track)
          : (length > 0 ? T.idleMarquee : T.emptyMarquee);
      const statusLabel = state.loading
        ? T.statusLoad
        : state.playing
          ? T.statusPlay
          : (state.currentIndex >= 0 && !state.stopped ? T.statusPause : T.statusStop);
      const displayTime = seekDrag !== null ? seekDrag : state.currentTime;
      const duration = state.duration > 0 ? state.duration : 0;
      const remaining = duration > 0 ? Math.max(0, duration - displayTime) : 0;
      const formatLabel = track && track.ext ? track.ext.toUpperCase() : '---';
      const trackCounter = `${track ? String(state.currentIndex + 1).padStart(2, '0') : '--'}/${String(Math.max(length, 0)).padStart(2, '0')}`;
      const balanceLabel = formatBalanceLabel(state.balance);

      React.useEffect(() => {
        setSeekDrag(null);
      }, [state.currentIndex]);

      const runPickFiles = React.useCallback(() => {
        if (fileInputRef.current) fileInputRef.current.click();
      }, []);

      const applyLibraryDirectory = React.useCallback((path) => {
        if (!path) return;
        Promise.resolve(engine.useLibraryDirectory(path)).catch((error) => {
          if (typeof console !== 'undefined') console.warn('[dsh-music-plus] library directory failed', error);
        });
      }, [engine]);

      const startLibraryPick = React.useCallback(() => {
        const workspace = typeof getUiWorkspace === 'function' ? getUiWorkspace() : uiWorkspace;
        let advertisedKind;
        try {
          const advertised = typeof window !== 'undefined' ? window.__DSH_DIRECTORY_PICKER_BACKEND__ : undefined;
          advertisedKind = advertised && typeof advertised.kind === 'string' ? advertised.kind : undefined;
        } catch {
          advertisedKind = undefined;
        }
        const canBrowse = typeof renderFactorySlot === 'function'
          && workspace
          && typeof workspace.listDirectory === 'function';
        if (canBrowse && advertisedKind === 'browse') {
          setFolderPickerOpen(true);
          return;
        }
        if (workspace && typeof workspace.pickDirectory === 'function') {
          Promise.resolve()
            .then(() => workspace.pickDirectory())
            .then((path) => {
              if (path) applyLibraryDirectory(path);
            })
            .catch((error) => {
              if (canBrowse) {
                setFolderPickerOpen(true);
                return;
              }
              const message = error && error.message ? error.message : String(error);
              if (engine.notify) engine.notify(T.libDirFailed.replace('{msg}', message), 'error');
            });
          return;
        }
        if (canBrowse) {
          setFolderPickerOpen(true);
          return;
        }
        if (engine.notify) engine.notify(T.libPickUnavailable, 'error');
      }, [T, applyLibraryDirectory, engine, getUiWorkspace, renderFactorySlot, uiWorkspace]);

      const showInlineAuth = React.useCallback((action, run) => {
        setInlineAuth({
          action,
          title: action === 'library' ? T.authLibraryTitle : T.authFilesTitle,
          message: action === 'library' ? T.authLibraryMessage : T.authMessage,
          run,
        });
      }, [T]);

      const authorizeThen = React.useCallback((action, run) => {
        if (hasLocalAuthorization(action)) {
          run();
          return;
        }
        if (typeof requestAuthorization !== 'function') {
          showInlineAuth(action, run);
          return;
        }
        Promise.resolve(requestAuthorization(action, T)).then((outcome) => {
          if (outcome === true) run();
          else if (outcome !== false) showInlineAuth(action, run);
        }).catch((error) => {
          if (typeof console !== 'undefined') console.warn('[dsh-music-plus] authorization failed', error);
          showInlineAuth(action, run);
        });
      }, [T, requestAuthorization, showInlineAuth]);

      const pickFiles = React.useCallback(() => {
        authorizeThen('files', runPickFiles);
      }, [authorizeThen, runPickFiles]);

      const pickLibrary = React.useCallback(() => {
        authorizeThen('library', startLibraryPick);
      }, [authorizeThen, startLibraryPick]);

      const allowInlineAuth = () => {
        if (!inlineAuth) return;
        const pending = inlineAuth;
        setInlineAuth(null);
        rememberLocalAuthorization(pending.action);
        pending.run();
      };
      const cancelInlineAuth = () => setInlineAuth(null);

      const onFilesPicked = (event) => {
        const files = event.target && event.target.files ? Array.from(event.target.files) : [];
        if (files.length > 0) engine.addLocalFiles(files);
        if (event.target) event.target.value = '';
      };

      const hasFiles = (event) => {
        try {
          const types = event.dataTransfer && event.dataTransfer.types;
          if (!types) return false;
          // DOMStringList has contains; arrays have includes.
          if (typeof types.contains === 'function') return types.contains('Files');
          return Array.from(types).includes('Files');
        } catch {
          return false;
        }
      };

      const onDragEnter = (event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        setDragOver(true);
      };
      const onDragOver = (event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        try {
          event.dataTransfer.dropEffect = 'copy';
        } catch {
          // ignore
        }
        if (!dragOver) setDragOver(true);
      };
      const onDragLeave = (event) => {
        if (event.currentTarget && event.relatedTarget && event.currentTarget.contains(event.relatedTarget)) return;
        setDragOver(false);
      };
      const onDrop = (event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        setDragOver(false);
        const files = event.dataTransfer && event.dataTransfer.files ? Array.from(event.dataTransfer.files) : [];
        if (files.length > 0) engine.addLocalFiles(files);
      };

      const onSeekChange = (value, info) => {
        if (info && info.final) {
          setSeekDrag(null);
          engine.seek(value);
        } else {
          setSeekDrag(value);
        }
      };

      const isPaused = Boolean(track) && !state.playing && !state.stopped;

      return h('div', {
        className: `dmp-root${dragOver ? ' is-dragging' : ''}`,
        'data-wide': 'true',
        onDragEnter,
        onDragOver,
        onDragLeave,
        onDrop,
      },
      h('style', null, CSS),
      h('input', {
        ref: fileInputRef,
        className: 'dmp-file-input',
        type: 'file',
        multiple: true,
        tabIndex: -1,
        'aria-hidden': 'true',
        accept: '.mp3,.wma,.wav,.aac,.flac,.m4a,.m4b,.ogg,.oga,.opus,.webm,.weba,audio/*',
        onChange: onFilesPicked,
      }),
      dragOver ? h('div', { className: 'dmp-drop' }, h('div', { className: 'dmp-drop-label' }, T.dragHint)) : null,
      state.minimized
        ? h(MinimizedPlayer, {
          key: 'mini',
          engine,
          state,
          T,
          seekValue: displayTime,
          duration,
          onSeekChange,
        })
        : h('section', { key: 'main', className: 'dmp-window dmp-main-window', 'aria-label': 'DSH Music Plus' },
        h('div', { className: 'dmp-titlebar' },
          h(IconBrand),
          h('span', { className: 'dmp-title' }, 'DSH MUSIC+'),
          h('span', { className: 'dmp-title-spacer' }),
          h('span', { className: `dmp-title-led${state.playing ? ' is-on' : ''}`, 'aria-hidden': 'true' }),
          h('button', {
            type: 'button',
            className: 'dmp-title-button',
            onClick: () => engine.toggleMinimized(),
            'aria-label': T.minimize,
            title: T.minimize,
          }, '–')),
        h('div', { className: 'dmp-lcd' },
          h(Marquee, { text: displayText, active: state.playing, error: Boolean(state.error) }),
          h('div', { className: 'dmp-lcd-main' },
            h('div', { className: 'dmp-time-col' },
              h('div', { className: 'dmp-time', 'aria-label': T.seek }, formatTime(displayTime)),
              h('div', { className: 'dmp-time-total' }, duration > 0 ? `-${formatTime(remaining)}` : '--:--')),
            h('div', { className: 'dmp-lcd-right' },
              h('div', { className: 'dmp-status-row' },
                h('span', {
                  className: `dmp-status${state.playing ? ' is-playing' : ''}${state.error ? ' is-error' : ''}`,
                }, statusLabel),
                h('span', { className: 'dmp-lcd-meta' }, `${trackCounter} ${formatLabel}`)),
              h(Visualizer, { engine }))),
          h('div', { className: 'dmp-seek-row' },
            h(Slider, {
              orientation: 'horizontal',
              value: displayTime,
              min: 0,
              max: duration > 0 ? duration : 1,
              disabled: duration <= 0,
              ariaLabel: T.seek,
              title: T.seek,
              onChange: onSeekChange,
              format: formatTime,
            }))),
        h('div', { className: 'dmp-controls' },
          h('button', { type: 'button', className: 'dmp-btn', onClick: () => engine.prev(), 'aria-label': T.prev, title: T.prev }, h(IconPrev)),
          h('button', {
            type: 'button',
            className: `dmp-btn${state.playing ? ' is-lit' : ''}`,
            onClick: () => engine.play(),
            'aria-label': T.play,
            title: T.play,
          }, h(IconPlay)),
          h('button', {
            type: 'button',
            className: `dmp-btn${isPaused ? ' is-lit' : ''}`,
            onClick: () => engine.pause(),
            'aria-label': T.pause,
            title: T.pause,
          }, h(IconPause)),
          h('button', { type: 'button', className: 'dmp-btn', onClick: () => engine.stop(), 'aria-label': T.stop, title: T.stop }, h(IconStop)),
          h('button', { type: 'button', className: 'dmp-btn', onClick: () => engine.next(), 'aria-label': T.next, title: T.next }, h(IconNext)),
          h('button', { type: 'button', className: 'dmp-btn', onClick: pickFiles, 'aria-label': T.eject, title: T.eject }, h(IconEject))),
        h('div', { className: 'dmp-mixer' },
          h('div', { className: 'dmp-mixer-col' },
            h('div', { className: 'dmp-slider-label' },
              h('span', null, T.volumeShort),
              h('span', null, `${Math.round(state.volume * 100)}`)),
            h(Slider, {
              orientation: 'horizontal',
              value: state.volume,
              min: 0,
              max: 1,
              ariaLabel: T.volume,
              title: T.volume,
              onChange: (value) => engine.setVolume(value),
              format: (value) => `${Math.round(value * 100)}%`,
            })),
          h('div', { className: 'dmp-mixer-col' },
            h('div', { className: 'dmp-slider-label' },
              h('span', null, T.balanceShort),
              h('span', null, balanceLabel)),
            h(Slider, {
              orientation: 'horizontal',
              value: state.balance,
              min: -1,
              max: 1,
              bipolar: true,
              fill: true,
              ariaLabel: T.balance,
              title: T.balance,
              onChange: (value) => engine.setBalance(value),
              format: formatBalanceLabel,
            }))),
        h('div', { className: 'dmp-toggles' },
          h('button', {
            type: 'button',
            className: `dmp-toggle${state.shuffle ? ' is-on' : ''}`,
            'aria-pressed': state.shuffle,
            onClick: () => engine.toggleShuffle(),
            title: T.shuffle,
          }, h('span', { className: 'dmp-led' }), T.shuffleShort),
          h('button', {
            type: 'button',
            className: `dmp-toggle${state.repeat ? ' is-on' : ''}`,
            'aria-pressed': state.repeat,
            onClick: () => engine.toggleRepeat(),
            title: T.repeat,
          }, h('span', { className: 'dmp-led' }), T.repeatShort),
          h('button', {
            type: 'button',
            className: `dmp-toggle${state.repeatOne ? ' is-on' : ''}`,
            'aria-pressed': state.repeatOne,
            onClick: () => engine.toggleRepeatOne(),
            title: T.repeatOne,
          }, h('span', { className: 'dmp-led' }), T.repeatOneShort),
          h('button', {
            type: 'button',
            className: `dmp-toggle${state.eqOpen ? ' is-on' : ''}`,
            'aria-pressed': state.eqOpen,
            onClick: () => engine.toggleEqPanel(),
            title: T.eq,
          }, T.eqShort),
          h('button', {
            type: 'button',
            className: `dmp-toggle${state.playlistOpen ? ' is-on' : ''}`,
            'aria-pressed': state.playlistOpen,
            onClick: () => engine.togglePlaylist(),
            title: T.playlist,
          }, T.playlistShort))),
      state.eqOpen && !state.minimized ? h(EqPanel, { key: 'eq', engine, state, T }) : null,
      state.playlistOpen && !state.minimized ? h(PlaylistPanel, { key: 'playlist', engine, state, T, onPickFiles: pickFiles, onPickLibrary: pickLibrary }) : null,
      folderPickerOpen && renderFactorySlot && uiWorkspace && typeof uiWorkspace.listDirectory === 'function'
        ? renderFactorySlot('directory.browser.dialog', {
          open: true,
          busy: false,
          listDirectory: (path, signal) => uiWorkspace.listDirectory(path, signal),
          ...(typeof uiWorkspace.createDirectory === 'function'
            ? { createDirectory: (path, name) => uiWorkspace.createDirectory(path, name) }
            : {}),
          onOpen: (path) => {
            setFolderPickerOpen(false);
            if (path) applyLibraryDirectory(path);
          },
          onClose: () => setFolderPickerOpen(false),
        }, { fallback: null })
        : null,
      inlineAuth ? h('div', {
        className: 'dmp-auth',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': inlineAuth.title,
      },
      h('div', { className: 'dmp-auth-title' }, inlineAuth.title),
      h('div', { className: 'dmp-auth-msg' }, inlineAuth.message),
      h('div', { className: 'dmp-auth-actions' },
        h('button', { type: 'button', className: 'dmp-pl-tool', onClick: cancelInlineAuth }, T.authCancel),
        h('button', { type: 'button', className: 'dmp-pl-tool dmp-auth-allow', onClick: allowInlineAuth }, T.authAllow))) : null);
    }

    // ---------------------------------------------------------------------
    // Collapsed rail button
    // ---------------------------------------------------------------------

    function CompactRail({ engine, state, T }) {
      const playing = state.playing;
      return h('div', { className: 'dmp-compact', 'data-playing': playing ? 'true' : 'false' },
        h('style', null, CSS),
        h('button', {
          type: 'button',
          className: 'dmp-compact-btn',
          onClick: () => engine.togglePlay(),
          'aria-label': playing ? T.compactPause : T.compactPlay,
          title: T.compactHint,
        },
        playing ? h(IconPause) : h(IconPlay),
        h('span', { className: 'dmp-compact-led', 'aria-hidden': 'true' })));
    }

    // ---------------------------------------------------------------------
    // Slot entry component
    // ---------------------------------------------------------------------

    function MusicPlayer(props) {
      const engine = props.engine;
      const state = React.useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot);
      const T = React.useMemo(() => createTranslator(detectLanguage()), []);
      if (props.wide === false) return h(CompactRail, { engine, state, T });
      return h(WidePlayer, {
        engine,
        state,
        T,
        getUiWorkspace: props.getUiWorkspace,
        renderFactorySlot: props.renderFactorySlot,
        requestAuthorization: props.requestAuthorization,
      });
    }

    // ---------------------------------------------------------------------
    // Classic skin styles (all selectors prefixed with dmp-)
    // ---------------------------------------------------------------------

    const CSS = `
.dmp-root, .dmp-compact {
  --dmp-border: #050505;
  --dmp-face: #363636;
  --dmp-face-hi: #7c7c7c;
  --dmp-face-lo: #151515;
  --dmp-lcd: #061009;
  --dmp-lcd-line: #173121;
  --dmp-green: #2bf274;
  --dmp-green-soft: #1bae56;
  --dmp-green-dim: #0d5c31;
  --dmp-amber: #ffd34d;
  --dmp-red: #ff6a5c;
  --dmp-blue-1: #2b57c9;
  --dmp-blue-2: #173786;
  --dmp-blue-3: #0e2563;
}
div:has(> [data-slot="sidebar.footer.action"] .dmp-root[data-wide="true"]) {
  flex-wrap: wrap;
  align-items: flex-end;
  row-gap: 4px;
}
.dmp-root {
  width: 100%;
  flex: 1 0 100%;
  min-width: 0;
  box-sizing: border-box;
  position: relative;
  margin-top: 4px;
  color: #d8d8d8;
  font-family: Tahoma, "Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif;
  font-size: 11px;
  line-height: 1.2;
  text-align: left;
  user-select: none;
  -webkit-user-select: none;
  -webkit-tap-highlight-color: transparent;
  color-scheme: dark;
  isolation: isolate;
}
.dmp-root *, .dmp-root *::before, .dmp-root *::after { box-sizing: border-box; }
.dmp-file-input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  overflow: hidden;
  pointer-events: none;
  clip: rect(0 0 0 0);
}
.dmp-drop {
  position: absolute;
  inset: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(4, 12, 8, 0.84);
  border: 1px dashed var(--dmp-green);
  color: var(--dmp-green);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-shadow: 0 0 6px rgba(43, 242, 116, 0.55);
  pointer-events: none;
}
.dmp-drop-label { padding: 6px 10px; border: 1px solid rgba(43, 242, 116, 0.4); background: rgba(6, 16, 9, 0.92); }
.dmp-window {
  background: linear-gradient(180deg, #3d3d3d 0%, #2c2c2c 100%);
  border: 1px solid var(--dmp-border);
  border-radius: 2px;
  padding: 3px;
  box-shadow: inset 1px 1px 0 rgba(255, 255, 255, 0.3), inset -1px -1px 0 #0d0d0d, 0 3px 10px rgba(0, 0, 0, 0.38);
}
.dmp-titlebar {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 17px;
  margin: -3px -3px 3px;
  padding: 0 4px;
  background: linear-gradient(180deg, var(--dmp-blue-1) 0%, var(--dmp-blue-2) 55%, var(--dmp-blue-3) 100%);
  border-bottom: 1px solid #050d29;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.32), inset 0 -1px 0 rgba(0, 0, 0, 0.42);
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.07em;
  text-shadow: 0 1px 1px rgba(0, 0, 0, 0.7);
  overflow: hidden;
  white-space: nowrap;
}
.dmp-titlebar-sm { height: 15px; font-size: 9px; }
.dmp-eq-window .dmp-titlebar, .dmp-playlist-window .dmp-titlebar { margin: -3px -3px 0; }
.dmp-title { flex: none; }
.dmp-title-sep { color: rgba(255, 255, 255, 0.55); }
.dmp-subtitle { color: rgba(255, 255, 255, 0.72); font-weight: 400; font-size: 9px; letter-spacing: 0.08em; }
.dmp-title-note { color: rgba(255, 255, 255, 0.66); font-weight: 400; font-size: 8px; letter-spacing: 0.04em; }
.dmp-title-spacer { flex: 1 1 auto; }
.dmp-title-led {
  flex: none;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #0a1a0d;
  box-shadow: inset 0 0 1px #000;
}
.dmp-title-led.is-on { background: var(--dmp-green); box-shadow: 0 0 6px rgba(43, 242, 116, 0.85); }
.dmp-title-button {
  flex: none;
  appearance: none;
  -webkit-appearance: none;
  width: 14px;
  height: 12px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid rgba(0, 0, 0, 0.65);
  border-radius: 1px;
  background: linear-gradient(180deg, #d3d3d3, #8a8a8a);
  box-shadow: inset 1px 1px 0 #fff, inset -1px -1px 0 #3a3a3a;
  color: #111;
  font: inherit;
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
  cursor: pointer;
}
.dmp-title-button:hover { background: linear-gradient(180deg, #f2f2f2, #a2a2a2); }
.dmp-title-button:active { box-shadow: inset 1px 1px 0 #3a3a3a, inset -1px -1px 0 #efefef; }
.dmp-lcd {
  position: relative;
  margin-top: 3px;
  padding: 4px 5px 5px;
  background: var(--dmp-lcd);
  border: 1px solid #000;
  box-shadow: inset 1px 1px 0 var(--dmp-lcd-line), inset -1px -1px 0 #0a180f;
  color: var(--dmp-green);
  font-family: "Lucida Console", "Consolas", "Courier New", monospace;
  overflow: hidden;
}
.dmp-lcd::after {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: repeating-linear-gradient(0deg, rgba(255, 255, 255, 0.028) 0, rgba(255, 255, 255, 0.028) 1px, transparent 1px, transparent 3px);
}
.dmp-marquee {
  position: relative;
  height: 15px;
  line-height: 15px;
  margin-bottom: 3px;
  padding-bottom: 2px;
  border-bottom: 1px solid rgba(43, 242, 116, 0.18);
  overflow: hidden;
  white-space: nowrap;
  font-size: 12px;
  letter-spacing: 0.02em;
  text-shadow: 0 0 5px rgba(43, 242, 116, 0.42);
}
.dmp-marquee.is-error { color: #ff7466; text-shadow: 0 0 5px rgba(255, 116, 102, 0.45); }
.dmp-marquee-measure {
  position: absolute;
  left: 0;
  top: 0;
  visibility: hidden;
  white-space: nowrap;
  pointer-events: none;
}
.dmp-marquee-text-static { display: inline-block; }
.dmp-marquee-inner {
  display: inline-flex;
  white-space: nowrap;
  animation-name: dmp-marquee;
  animation-timing-function: linear;
  animation-iteration-count: infinite;
  will-change: transform;
}
.dmp-marquee-text { display: inline-block; padding-right: 28px; }
@keyframes dmp-marquee {
  from { transform: translateX(0); }
  to { transform: translateX(var(--dmp-marquee-distance)); }
}
.dmp-lcd-main { display: flex; align-items: stretch; gap: 6px; }
.dmp-time-col { flex: none; width: 86px; min-width: 0; }
.dmp-time {
  font-size: 23px;
  line-height: 23px;
  font-weight: 700;
  letter-spacing: 0.5px;
  font-variant-numeric: tabular-nums;
  text-shadow: 0 0 6px rgba(43, 242, 116, 0.55);
}
.dmp-time-total {
  margin-top: 1px;
  font-size: 9px;
  line-height: 11px;
  color: var(--dmp-green-soft);
  letter-spacing: 0.6px;
  font-variant-numeric: tabular-nums;
}
.dmp-lcd-right { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.dmp-status-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  font-size: 8px;
  line-height: 10px;
  letter-spacing: 0.08em;
  color: var(--dmp-green-soft);
  white-space: nowrap;
}
.dmp-status { font-weight: 700; color: var(--dmp-green-soft); }
.dmp-status.is-playing { color: var(--dmp-green); text-shadow: 0 0 5px rgba(43, 242, 116, 0.55); }
.dmp-status.is-error { color: var(--dmp-red); }
.dmp-lcd-meta { color: #2f9a5b; font-size: 8px; letter-spacing: 0.04em; overflow: hidden; text-overflow: ellipsis; }
.dmp-vis { display: block; width: 100%; height: 30px; flex: 1 1 auto; min-height: 24px; image-rendering: pixelated; }
.dmp-seek-row { margin-top: 5px; }
.dmp-controls { display: flex; gap: 3px; margin-top: 5px; padding: 0 1px; }
.dmp-btn {
  appearance: none;
  -webkit-appearance: none;
  flex: 1 1 0;
  min-width: 0;
  height: 27px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid #060606;
  border-radius: 2px;
  background: linear-gradient(180deg, #6b6b6b 0%, #4a4a4a 48%, #353535 100%);
  box-shadow: inset 1px 1px 0 #a0a0a0, inset -1px -1px 0 #1a1a1a, 0 1px 0 rgba(255, 255, 255, 0.06);
  color: #121212;
  cursor: pointer;
  font: inherit;
  line-height: 1;
}
.dmp-btn:hover { background: linear-gradient(180deg, #7c7c7c 0%, #575757 48%, #414141 100%); }
.dmp-btn:active { background: linear-gradient(180deg, #343434 0%, #484848 100%); box-shadow: inset 1px 1px 0 #101010, inset -1px -1px 0 #888888; }
.dmp-btn:focus-visible { outline: 1px solid var(--dmp-green); outline-offset: 1px; }
.dmp-btn svg { display: block; width: 15px; height: 15px; }
.dmp-btn.is-lit { color: #0c1b10; background: linear-gradient(180deg, #a9e8b4 0%, #6fbe7d 50%, #4b9759 100%); box-shadow: inset 1px 1px 0 #e5ffe9, inset -1px -1px 0 #1e4a28; }
.dmp-mixer { display: flex; gap: 6px; margin-top: 5px; padding: 0 1px; }
.dmp-mixer-col { flex: 1 1 0; min-width: 0; }
.dmp-slider-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 1px;
  padding: 0 2px;
  font-size: 9px;
  line-height: 11px;
  letter-spacing: 0.04em;
  color: #c2c2c2;
  text-shadow: 0 -1px 0 #000;
}
.dmp-slider-label span:last-child { color: var(--dmp-green-soft); font-family: "Lucida Console", monospace; letter-spacing: 0; text-shadow: none; }
.dmp-slider { position: relative; cursor: pointer; touch-action: none; user-select: none; -webkit-user-select: none; outline: none; }
.dmp-slider.is-disabled { cursor: default; opacity: 0.55; }
.dmp-slider:focus-visible { outline: 1px dotted var(--dmp-green); outline-offset: 1px; }
.dmp-hslider { width: 100%; height: 16px; }
.dmp-hslider .dmp-slider-track {
  position: absolute;
  left: 5px;
  right: 5px;
  top: 50%;
  height: 4px;
  transform: translateY(-50%);
  background: #070707;
  border-radius: 1px;
  box-shadow: inset 1px 1px 0 #000, inset -1px -1px 0 #5b5b5b;
}
.dmp-hslider .dmp-slider-thumb {
  position: absolute;
  top: 50%;
  width: 10px;
  height: 14px;
  transform: translate(-50%, -50%);
  border: 1px solid var(--dmp-border);
  border-radius: 1px;
  background: linear-gradient(180deg, #b0b0b0 0%, #6a6a6a 45%, #3c3c3c 100%);
  box-shadow: inset 1px 1px 0 #e0e0e0, inset -1px -1px 0 #1f1f1f;
  pointer-events: none;
}
.dmp-vslider { width: 16px; height: 66px; }
.dmp-vslider .dmp-slider-track {
  position: absolute;
  top: 5px;
  bottom: 5px;
  left: 50%;
  width: 4px;
  transform: translateX(-50%);
  background: #070707;
  border-radius: 1px;
  box-shadow: inset 1px 1px 0 #000, inset -1px -1px 0 #5b5b5b;
}
.dmp-vslider .dmp-slider-thumb {
  position: absolute;
  left: 50%;
  width: 16px;
  height: 8px;
  transform: translate(-50%, -50%);
  border: 1px solid var(--dmp-border);
  border-radius: 1px;
  background: linear-gradient(180deg, #b0b0b0 0%, #6a6a6a 45%, #3c3c3c 100%);
  box-shadow: inset 1px 1px 0 #e0e0e0, inset -1px -1px 0 #1f1f1f;
  pointer-events: none;
}
.dmp-slider-fill {
  position: absolute;
  background: linear-gradient(180deg, #5cffa5 0%, #1da856 100%);
  opacity: 0.92;
  pointer-events: none;
}
.dmp-hslider .dmp-slider-fill { top: 1px; bottom: 1px; }
.dmp-vslider .dmp-slider-fill { left: 1px; right: 1px; }
.dmp-slider-track.is-bipolar-horizontal::before {
  content: "";
  position: absolute;
  left: 50%;
  top: -3px;
  bottom: -3px;
  width: 1px;
  background: rgba(43, 242, 116, 0.42);
}
.dmp-slider-track.is-bipolar-vertical::before {
  content: "";
  position: absolute;
  left: -3px;
  right: -3px;
  top: 50%;
  height: 1px;
  background: rgba(43, 242, 116, 0.42);
}
.dmp-toggles { display: flex; gap: 3px; margin-top: 5px; padding: 0 1px; }
.dmp-toggle {
  appearance: none;
  -webkit-appearance: none;
  flex: 1 1 0;
  min-width: 0;
  height: 16px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  border: 1px solid #070707;
  border-radius: 1px;
  background: linear-gradient(180deg, #444444 0%, #2d2d2d 100%);
  box-shadow: inset 1px 1px 0 #6a6a6a, inset -1px -1px 0 #121212;
  color: #b9b9b9;
  font: inherit;
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.02em;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
}
.dmp-toggle:hover { color: #ffffff; }
.dmp-toggle:active { box-shadow: inset 1px 1px 0 #101010, inset -1px -1px 0 #5a5a5a; }
.dmp-toggle:focus-visible { outline: 1px solid var(--dmp-green); outline-offset: 1px; }
.dmp-toggle.is-on {
  color: #b9ff86;
  background: linear-gradient(180deg, #2c4a32 0%, #1b2e20 100%);
  box-shadow: inset 1px 1px 0 #0a150c, inset -1px -1px 0 #5c8a63;
  text-shadow: 0 0 4px rgba(43, 242, 116, 0.55);
}
.dmp-led { flex: none; width: 4px; height: 4px; border-radius: 50%; background: #3a3a3a; box-shadow: inset 0 0 1px #000; }
.dmp-toggle.is-on .dmp-led { background: var(--dmp-green); box-shadow: 0 0 4px var(--dmp-green); }
.dmp-eq-window, .dmp-playlist-window { margin-top: 4px; }
.dmp-eq-body { display: flex; flex-direction: column; gap: 3px; padding: 4px 2px 2px; }
.dmp-eq-bands { display: flex; align-items: flex-end; justify-content: space-between; gap: 1px; }
.dmp-eq-col { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; align-items: center; gap: 2px; }
.dmp-eq-col .dmp-vslider { width: 100%; max-width: 18px; height: 62px; }
.dmp-eq-label {
  width: 100%;
  overflow: hidden;
  text-align: center;
  font-family: "Lucida Console", "Microsoft YaHei", monospace;
  font-size: 8px;
  line-height: 9px;
  letter-spacing: 0;
  color: #b9b9b9;
  text-shadow: 0 -1px 0 #000;
}
.dmp-eq-actions { display: flex; align-items: center; justify-content: center; gap: 3px; padding-top: 1px; }
.dmp-eq-actions .dmp-toggle { flex: 0 0 48px; }
.dmp-eq-preset-wrap { position: relative; flex: 1 1 auto; min-width: 0; display: flex; align-items: center; }
.dmp-eq-preset {
  appearance: none;
  -webkit-appearance: none;
  width: 100%;
  height: 16px;
  padding: 0 13px 0 5px;
  border: 1px solid #070707;
  border-radius: 1px;
  background: linear-gradient(180deg, #444444 0%, #2d2d2d 100%);
  box-shadow: inset 1px 1px 0 #6a6a6a, inset -1px -1px 0 #121212;
  color: #b9b9b9;
  font: inherit;
  font-size: 9px;
  font-weight: 700;
  line-height: 1;
  cursor: pointer;
  outline: none;
}
.dmp-eq-preset:hover { color: #ffffff; }
.dmp-eq-preset:focus-visible { outline: 1px solid var(--dmp-green); outline-offset: 1px; }
.dmp-eq-preset option { background: #262626; color: #e8e8e8; }
.dmp-eq-caret {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-52%);
  color: #b9b9b9;
  font-size: 8px;
  line-height: 1;
  pointer-events: none;
}
.dmp-pl-toolbar { display: flex; gap: 2px; padding: 3px 2px; border-bottom: 1px solid #050505; }
.dmp-pl-tool {
  appearance: none;
  -webkit-appearance: none;
  flex: 1 1 0;
  min-width: 0;
  height: 17px;
  padding: 0;
  border: 1px solid #070707;
  border-radius: 1px;
  background: linear-gradient(180deg, #5b5b5b 0%, #3b3b3b 55%, #2c2c2c 100%);
  box-shadow: inset 1px 1px 0 #858585, inset -1px -1px 0 #141414;
  color: #d2d2d2;
  font: inherit;
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.02em;
  line-height: 1;
  cursor: pointer;
}
.dmp-pl-tool:hover:not(:disabled) { color: #fff; background: linear-gradient(180deg, #6d6d6d 0%, #4a4a4a 55%, #383838 100%); }
.dmp-pl-tool:active:not(:disabled) { box-shadow: inset 1px 1px 0 #111, inset -1px -1px 0 #777; }
.dmp-pl-tool:disabled { opacity: 0.5; cursor: default; }
.dmp-pl-tool.is-error { color: #ff8a7c; }
.dmp-auth {
  position: absolute;
  inset: 0;
  z-index: 30;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 7px;
  background: rgba(4, 12, 8, 0.96);
  border: 1px solid var(--dmp-green-soft);
  color: #d8d8d8;
  overflow: auto;
}
.dmp-auth-title { color: var(--dmp-green); font-size: 10px; font-weight: 700; line-height: 1.35; }
.dmp-auth-msg { color: #c8c8c8; font-size: 10px; line-height: 1.45; }
.dmp-auth-actions { display: flex; gap: 4px; margin-top: auto; }
.dmp-auth-actions .dmp-pl-tool { height: 20px; }
.dmp-auth-allow { color: #eaffef; }
.dmp-pl-view {
  position: relative;
  margin: 0 2px;
  background: #061009;
  border: 1px solid #000;
  box-shadow: inset 1px 1px 0 #173121, inset -1px -1px 0 #09160d;
  color: #cfe9d8;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: #3a3a3a #07110b;
  outline: none;
}
.dmp-pl-view:focus-visible { box-shadow: inset 0 0 0 1px rgba(43, 242, 116, 0.55); }
.dmp-pl-view::-webkit-scrollbar { width: 8px; }
.dmp-pl-view::-webkit-scrollbar-track { background: #07110b; border-left: 1px solid #000; }
.dmp-pl-view::-webkit-scrollbar-thumb { background: linear-gradient(90deg, #4a4a4a, #2a2a2a); border: 1px solid #000; box-shadow: inset 1px 1px 0 #6d6d6d; }
.dmp-pl-inner { min-height: 100%; }
.dmp-pl-row {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 18px;
  padding: 0 4px;
  color: #cfe9d8;
  font-family: Tahoma, "Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif;
  font-size: 11px;
  line-height: 18px;
  white-space: nowrap;
  cursor: pointer;
}
.dmp-pl-row:hover { background: rgba(43, 242, 116, 0.09); color: #ecffee; }
.dmp-pl-row.is-selected { background: #123e61; }
.dmp-pl-row.is-current { color: var(--dmp-green); background: rgba(18, 62, 97, 0.82); text-shadow: 0 0 4px rgba(43, 242, 116, 0.35); }
.dmp-pl-row.is-current.is-selected { background: #18547c; }
.dmp-pl-num { flex: none; width: 22px; text-align: right; color: #3f7a58; font-family: "Lucida Console", monospace; font-size: 10px; }
.dmp-pl-row.is-current .dmp-pl-num { color: var(--dmp-green); }
.dmp-pl-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dmp-pl-artist { color: #79ad8c; }
.dmp-pl-row.is-current .dmp-pl-artist { color: #6ede9d; }
.dmp-pl-dur { flex: none; width: 36px; text-align: right; color: #5b8f70; font-family: "Lucida Console", monospace; font-size: 10px; }
.dmp-pl-row.is-current .dmp-pl-dur { color: var(--dmp-green-soft); }
.dmp-pl-empty { padding: 10px 8px; color: #5e9b75; font-size: 10px; line-height: 1.55; text-align: center; white-space: pre-line; }
.dmp-pl-status {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 3px 4px 1px;
  font-size: 8px;
  line-height: 10px;
  letter-spacing: 0.04em;
  color: #9cc1aa;
  white-space: nowrap;
  overflow: hidden;
}
.dmp-pl-status > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.dmp-pl-status .is-error { color: #ff8a7c; }
.dmp-mini-window { padding: 4px; }
.dmp-mini-row { display: flex; align-items: center; gap: 4px; }
.dmp-mini-title {
  flex: 1 1 auto;
  min-width: 0;
  height: 20px;
  padding: 0 5px;
  display: flex;
  align-items: center;
  background: var(--dmp-lcd);
  border: 1px solid #000;
  box-shadow: inset 1px 1px 0 var(--dmp-lcd-line), inset -1px -1px 0 #0a180f;
  color: var(--dmp-green);
  font-family: "Lucida Console", "Consolas", "Courier New", monospace;
  overflow: hidden;
}
.dmp-mini-title .dmp-marquee {
  flex: 1 1 auto;
  width: 100%;
  height: 16px;
  line-height: 16px;
  margin: 0;
  padding: 0;
  border-bottom: 0;
  font-size: 11px;
}
.dmp-mini-restore {
  appearance: none;
  -webkit-appearance: none;
  flex: none;
  height: 20px;
  padding: 0 7px;
  border: 1px solid #070707;
  border-radius: 1px;
  background: linear-gradient(180deg, #b9b9b9 0%, #7d7d7d 48%, #5a5a5a 100%);
  box-shadow: inset 1px 1px 0 #f0f0f0, inset -1px -1px 0 #2a2a2a;
  color: #111;
  font: inherit;
  font-size: 9px;
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
}
.dmp-mini-restore:hover { background: linear-gradient(180deg, #d2d2d2 0%, #939393 48%, #6c6c6c 100%); }
.dmp-mini-restore:active { background: linear-gradient(180deg, #5a5a5a 0%, #858585 100%); box-shadow: inset 1px 1px 0 #222222, inset -1px -1px 0 #cfcfcf; }
.dmp-mini-restore:focus-visible { outline: 1px solid var(--dmp-green); outline-offset: 1px; }
.dmp-mini-seek { margin: 4px 1px 3px; }
.dmp-mini-controls { display: flex; gap: 3px; }
.dmp-mini-controls .dmp-btn { height: 24px; }
.dmp-compact { display: inline-flex; }
.dmp-compact-btn {
  appearance: none;
  -webkit-appearance: none;
  position: relative;
  width: 36px;
  height: 36px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid #060606;
  border-radius: 4px;
  background: linear-gradient(180deg, #5d5d5d 0%, #3c3c3c 50%, #2d2d2d 100%);
  box-shadow: inset 1px 1px 0 #909090, inset -1px -1px 0 #161616;
  color: #d6d6d6;
  cursor: pointer;
}
.dmp-compact-btn:hover { color: #fff; background: linear-gradient(180deg, #6d6d6d 0%, #4a4a4a 50%, #383838 100%); }
.dmp-compact-btn:active { box-shadow: inset 1px 1px 0 #121212, inset -1px -1px 0 #7a7a7a; }
.dmp-compact-btn:focus-visible { outline: 1px solid var(--dmp-green); outline-offset: 1px; }
.dmp-compact-btn svg { display: block; width: 16px; height: 16px; }
.dmp-compact-led { position: absolute; right: 4px; top: 4px; width: 4px; height: 4px; border-radius: 50%; background: #2a2a2a; box-shadow: inset 0 0 1px #000; }
.dmp-compact[data-playing="true"] .dmp-compact-led { background: var(--dmp-green); box-shadow: 0 0 5px var(--dmp-green); }
@media (prefers-reduced-motion: reduce) {
  .dmp-marquee-inner { animation: none; }
}
`;

    // ---------------------------------------------------------------------
    // Cordis client entry
    // ---------------------------------------------------------------------

    function apply(ctx) {
      const engine = createEngine();
      try {
        if (ctx && typeof ctx.effect === 'function') {
          ctx.effect(() => {
            Promise.resolve(engine.start()).catch((error) => {
              if (typeof console !== 'undefined') console.warn('[dsh-music-plus] engine start failed', error);
            });
            return () => engine.dispose();
          }, 'dsh-music-plus: engine');
        } else {
          Promise.resolve(engine.start()).catch((error) => {
            if (typeof console !== 'undefined') console.warn('[dsh-music-plus] engine start failed', error);
          });
        }
      } catch {
        engine.start();
      }

      let slots;
      try {
        slots = (ctx && typeof ctx.get === 'function' && ctx.get('slots')) || (ctx && ctx.slots);
      } catch {
        slots = ctx && ctx.slots;
      }
      if (!slots || typeof slots.inject !== 'function' || typeof slots.register !== 'function') {
        if (typeof console !== 'undefined') console.warn('[dsh-music-plus] slots service unavailable; player not registered');
        return;
      }
      const getUiWorkspace = () => {
        try {
          if (ctx && typeof ctx.get === 'function') {
            const service = ctx.get('uiWorkspace');
            if (service) return service;
          }
        } catch {
          // service unavailable
        }
        return (ctx && ctx.uiWorkspace) || undefined;
      };

      const getUiSession = () => {
        try {
          if (ctx && typeof ctx.get === 'function') {
            const service = ctx.get('uiSession');
            if (service) return service;
          }
        } catch {
          // service unavailable
        }
        return (ctx && ctx.uiSession) || undefined;
      };

      let publishMusicAuth = null;
      try {
        const uiSessionService = getUiSession();
        if (uiSessionService && typeof uiSessionService.registerPendingInteraction === 'function') {
          publishMusicAuth = uiSessionService.registerPendingInteraction(() => 0);
        }
      } catch (error) {
        if (typeof console !== 'undefined') console.warn('[dsh-music-plus] pending-interaction registration failed', error);
      }

      const currentSessionId = () => {
        try {
          const uiSessionService = getUiSession();
          const current = uiSessionService
            && uiSessionService.adapter
            && uiSessionService.adapter.current;
          const binding = current && typeof current.getSnapshot === 'function' ? current.getSnapshot() : null;
          return binding && typeof binding.key === 'string' ? binding.key : undefined;
        } catch {
          return undefined;
        }
      };

      const activeMusicAuths = new Map();
      const requestAuthorization = async (action, T) => {
        if (hasLocalAuthorization(action)) return true;
        const message = action === 'library' ? T.authLibraryMessage : T.authMessage;
        const sessionId = currentSessionId();
        if (publishMusicAuth && sessionId !== undefined) {
          const requestKey = `${sessionId}:${action}`;
          const existing = activeMusicAuths.get(requestKey);
          if (existing) {
            const outcome = await existing.result.catch(() => 'rejected');
            if (outcome === 'allowed') {
              rememberLocalAuthorization(action);
              return true;
            }
            return false;
          }
          const pending = new PendingMusicAuth(sessionId, {
            action,
            title: action === 'library' ? T.authLibraryTitle : T.authFilesTitle,
            description: message,
            allowLabel: T.authAllow,
          });
          const completed = Promise.withResolvers();
          const remove = publishMusicAuth(pending, async () => {
            pending.delegate();
            await completed.promise;
          });
          activeMusicAuths.set(requestKey, pending);
          try {
            const outcome = await pending.result;
            if (outcome === 'allowed') {
              rememberLocalAuthorization(action);
              return true;
            }
            return false;
          } catch (error) {
            if (typeof console !== 'undefined' && !pending.isDelegation(error)) {
              console.warn('[dsh-music-plus] approval failed', error);
            }
            return false;
          } finally {
            remove();
            completed.resolve();
            if (activeMusicAuths.get(requestKey) === pending) activeMusicAuths.delete(requestKey);
          }
        }
        // Without an open Session there is no conversation surface for the
        // approval card; let the player show its inline prompt instead.
        return null;
      };

      try {
        slots.inject('conversation.composer', () => slots.register({
          name: 'conversation.composer',
          priority: 2,
          select: ({ pendingInteraction }) => (
            pendingInteraction && pendingInteraction.kind === 'music-auth' ? pendingInteraction : null
          ),
        }, MusicAuthComposerEntry));
      } catch (error) {
        if (typeof console !== 'undefined') console.warn('[dsh-music-plus] failed to register approval composer slot', error);
      }

      try {
        slots.inject('sidebar.footer.action', () => slots.register({
          name: 'sidebar.footer.action',
          id: 'dsh-music-plus',
          order: 60,
          inject: () => ({ engine, getUiWorkspace, requestAuthorization }),
        }, MusicPlayer));
      } catch (error) {
        if (typeof console !== 'undefined') console.warn('[dsh-music-plus] failed to register player slot', error);
      }
    }

    return {
      inject: ['slots', 'uiSession'],
      apply,
      __testables: {
        createEngine,
        formatTime,
        formatDuration,
        parseTrackName,
        isAudioFileName,
        isAudioFile,
        joinTrackName,
        formatBalanceLabel,
        sanitizeTrack,
        clamp,
        EQ_FREQUENCIES,
        EQ_LABELS,
        EQ_PRESETS,
        texts: TEXTS,
      },
    };
  },
});
