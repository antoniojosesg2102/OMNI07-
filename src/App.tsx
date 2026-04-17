import React, { useState, useEffect, useRef } from 'react';
import { 
  Download, Search, Folder, Play, Music, Video, Settings, Plus, MoreVertical,
  ChevronRight, HardDrive, Clock, CheckCircle2, Loader2, X, Globe, LogIn, Tag, Trash2,
  ExternalLink, ArrowLeft, ArrowRight, RotateCw, Activity, Moon, Sun, Palette, Image as ImageIcon, Layers, Share2, Minimize2, Maximize2
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  signInWithPopup, GoogleAuthProvider, onAuthStateChanged, User, signOut 
} from 'firebase/auth';
import { 
  collection, addDoc, query, where, getDocs, serverTimestamp, deleteDoc, doc, updateDoc, onSnapshot 
} from 'firebase/firestore';
import { auth, db } from './lib/firebase';
import { io } from 'socket.io-client';
import { Toaster, toast } from 'sonner';

const socket = io();

interface MediaInfo {
  title: string;
  thumbnail: string;
  formats: any[];
  subtitles: {
    language: string;
    vssId: string;
    url: string;
    languageCode: string;
  }[];
}

interface FirestoreDownload {
  id: string;
  title: string;
  filename: string;
  path: string;
  folder: string;
  tags: string[];
  type: 'video' | 'audio';
  userId: string;
}

interface UserSettings {
  defaultQuality: string;
  mode: 'dark' | 'light';
  accentColor: string;
  bgImage: string;
  autoCleanupEnabled?: boolean;
  storageLimitGB?: number;
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [url, setUrl] = useState('');
  const [info, setInfo] = useState<MediaInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [currentFolder, setCurrentFolder] = useState<string | null>(null);
  const [selectedFormat, setSelectedFormat] = useState<any>(null);
  const [userSettings, setUserSettings] = useState<UserSettings | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isConfirmDownloadOpen, setIsConfirmDownloadOpen] = useState(false);
  const [isMemoryOpen, setIsMemoryOpen] = useState(false);
  const [storageStats, setStorageStats] = useState<{ totalSize: number, folderStats: any[], limit: number } | null>(null);
  const [selectedSubs, setSelectedSubs] = useState<string[]>([]);
  const [activeMedia, setActiveMedia] = useState<FirestoreDownload | null>(null);
  const [isPlayerMinimized, setIsPlayerMinimized] = useState(false);
  const [dbDownloads, setDbDownloads] = useState<FirestoreDownload[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [view, setView] = useState<'home' | 'browser'>('home');
  const [browserUrl, setBrowserUrl] = useState('https://www.google.com');
  const [browserInput, setBrowserInput] = useState('https://www.google.com');
  const [activeDownloads, setActiveDownloads] = useState<Record<string, {
    percent: number;
    remaining: number;
    speed: number;
    title: string;
    thumbnail: string;
  }>>({});

  // Socket.io for progress
  useEffect(() => {
    socket.on('downloadProgress', (data) => {
      setActiveDownloads(prev => ({
        ...prev,
        [data.downloadId]: {
          ...prev[data.downloadId],
          percent: data.percent,
          remaining: data.remaining,
          speed: data.speed
        }
      }));
    });

    socket.on('downloadComplete', ({ downloadId }) => {
      const title = activeDownloads[downloadId]?.title || 'Archivo';
      toast.success(`Descarga completa: ${title}`);
      setActiveDownloads(prev => {
        const next = { ...prev };
        delete next[downloadId];
        return next;
      });
    });

    socket.on('downloadError', (data) => {
      toast.error(`Error en la descarga: ${data.error}`);
      setActiveDownloads(prev => {
        const next = { ...prev };
        delete next[data.downloadId];
        return next;
      });
    });

    return () => {
      socket.off('downloadProgress');
      socket.off('downloadComplete');
      socket.off('downloadError');
    };
  }, [activeDownloads]);

  // Firebase Auth
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => setUser(u));
    return unsub;
  }, []);

  // Sync Downloads from Firestore
  useEffect(() => {
    if (!user) {
      setDbDownloads([]);
      setUserSettings(null);
      return;
    }
    const q = query(collection(db, 'downloads'), where('userId', '==', user.uid));
    const unsub = onSnapshot(q, (snapshot) => {
      const data = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as FirestoreDownload));
      setDbDownloads(data);
    });

    // Sync Settings
    const unsubSettings = onSnapshot(doc(db, 'settings', user.uid), (docSnap) => {
      if (docSnap.exists()) {
        setUserSettings(docSnap.data() as any);
      }
    });

    return () => {
      unsub();
      unsubSettings();
    };
  }, [user]);

  // Apply User Settings
  useEffect(() => {
    if (!userSettings) return;
    
    // Apply theme
    document.documentElement.setAttribute('data-theme', userSettings.mode || 'dark');
    
    // Apply accent color
    if (userSettings.accentColor) {
      document.documentElement.style.setProperty('--bento-accent', userSettings.accentColor);
    } else {
      document.documentElement.style.removeProperty('--bento-accent');
    }

    // Apply background image
    if (userSettings.bgImage) {
      document.body.style.backgroundImage = `linear-gradient(rgba(0,0,0,${userSettings.mode === 'light' ? '0.1' : '0.6'}), rgba(0,0,0,${userSettings.mode === 'light' ? '0.1' : '0.6'})), url(${userSettings.bgImage})`;
    } else {
      document.body.style.backgroundImage = '';
    }
  }, [userSettings]);

  const login = async () => {
    const provider = new GoogleAuthProvider();
    try {
      await signInWithPopup(auth, provider);
    } catch (err) {
      console.error(err);
    }
  };

  const getInfo = async (targetUrl?: string) => {
    const urlToAnalyze = targetUrl || url;
    if (!urlToAnalyze) return;
    setLoading(true);
    setInfo(null);
    try {
      const res = await fetch('/api/info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: urlToAnalyze })
      });
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      setInfo(data);
      
      // Select format based on preferences
      let bestFormat = data.formats[0];
      if (userSettings?.defaultQuality) {
        const pref = userSettings.defaultQuality;
        if (pref === 'highest') {
          bestFormat = data.formats.reduce((prev: any, current: any) => {
            const getRes = (f: any) => parseInt(f.quality?.replace(/\D/g, '') || '0');
            return getRes(current) > getRes(prev) ? current : prev;
          });
        } else if (pref === 'audio') {
          bestFormat = data.formats.find((f: any) => !f.hasVideo && f.hasAudio) || data.formats.find((f: any) => f.hasAudio) || data.formats[0];
        } else if (pref.includes('p')) {
          bestFormat = data.formats.find((f: any) => f.quality?.toLowerCase().includes(pref)) || data.formats[0];
        }
      }
      setSelectedFormat(bestFormat);
      
      if (!targetUrl) setUrl(urlToAnalyze);
    } catch (err: any) {
      toast.error(`Error: ${err.message}`);
    } finally {
      setLoading(false);
    }
  };

  const startDownload = () => {
    if (!info || !selectedFormat || !user) return;
    setSelectedSubs([]);
    setIsConfirmDownloadOpen(true);
  };

  const executeDownload = async () => {
    if (!info || !selectedFormat || !user) return;
    setIsConfirmDownloadOpen(false);
    const downloadId = Math.random().toString(36).substring(7);
    
    // Add to active downloads
    setActiveDownloads(prev => ({
      ...prev,
      [downloadId]: {
        percent: 0,
        remaining: 0,
        speed: 0,
        title: info.title,
        thumbnail: info.thumbnail
      }
    }));
    toast.info(`Iniciando descarga: ${info.title.substring(0, 30)}...`);

    setDownloading(true);
    try {
      const folderName = currentFolder || 'General';

      // Download Subtitles
      for (const langCode of selectedSubs) {
        const sub = info.subtitles.find(s => s.languageCode === langCode);
        if (sub) {
          fetch('/api/subtitle', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ 
              subtitleUrl: sub.url, 
              title: info.title, 
              folder: folderName,
              languageCode: sub.languageCode 
            })
          }).then(r => r.json()).then(async (data) => {
             if (data.success) {
               await addDoc(collection(db, 'downloads'), {
                 title: `${info.title} (${sub.language})`,
                 filename: data.filename,
                 path: data.path,
                 folder: folderName,
                 type: 'audio', // Treat as audio for simple listing
                 tags: ['subtítulo', sub.languageCode],
                 userId: user.uid,
                 createdAt: serverTimestamp()
               });
             }
          });
        }
      }

      const res = await fetch('/api/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          url, 
          format: selectedFormat,
          folder: folderName,
          downloadId
        })
      });
      const data = await res.json();
      if (data.success) {
        // Save to Firestore
        await addDoc(collection(db, 'downloads'), {
          title: data.title,
          filename: data.filename,
          path: data.path,
          folder: folderName,
          type: data.type,
          tags: [],
          userId: user.uid,
          createdAt: serverTimestamp()
        });
        setUrl('');
        setInfo(null);
      }
    } catch (err) {
      console.error(err);
      toast.error('Error al iniciar la descarga');
    } finally {
      setDownloading(false);
    }
  };

  const deleteFile = async (dl: FirestoreDownload) => {
    if (!confirm('¿Estás seguro de eliminar este archivo?')) return;
    try {
      const res = await fetch('/api/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folder: dl.folder, filename: dl.filename })
      });
      if (res.ok) {
        await deleteDoc(doc(db, 'downloads', dl.id));
        setSelectedIds(prev => prev.filter(id => id !== dl.id));
      }
    } catch (err) {
      console.error(err);
    }
  };

  const deleteBulk = async () => {
    const toDelete = dbDownloads.filter(dl => selectedIds.includes(dl.id));
    if (!confirm(`¿Estás seguro de eliminar ${toDelete.length} archivos?`)) return;
    
    try {
      const res = await fetch('/api/delete-bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          files: toDelete.map(d => ({ folder: d.folder, filename: d.filename }))
        })
      });

      if (res.ok) {
        for (const dl of toDelete) {
          await deleteDoc(doc(db, 'downloads', dl.id));
        }
        setSelectedIds([]);
        toast.success(`${toDelete.length} archivos eliminados`);
      }
    } catch (err) {
      console.error(err);
      toast.error('Error en la eliminación masiva');
    }
  };

  const toggleSelect = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    setSelectedIds(prev => 
      prev.includes(id) ? prev.filter(i => i !== id) : [...prev, id]
    );
  };

  const addTag = async (dl: FirestoreDownload) => {
    const tag = prompt('Nueva etiqueta:');
    if (!tag) return;
    try {
      const updatedTags = [...(dl.tags || []), tag];
      await updateDoc(doc(db, 'downloads', dl.id), { tags: updatedTags });
    } catch (err) {
      console.error(err);
    }
  };

  const handleCreateFolder = async () => {
    const name = prompt('Nombre de la carpeta:');
    if (!name) return;
    try {
      await fetch('/api/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name })
      });
      setCurrentFolder(name);
    } catch (err) {
      console.error(err);
    }
  };

  const shareMedia = async (dl: FirestoreDownload) => {
    const fullUrl = `${window.location.origin}${dl.path}`;
    if (navigator.share) {
      try {
        await navigator.share({
          title: dl.title,
          text: `Mira esto: ${dl.title}`,
          url: fullUrl,
        });
      } catch (err) {
        console.error('Error sharing:', err);
      }
    } else {
      try {
        await navigator.clipboard.writeText(fullUrl);
        toast.success('Enlace copiado al portapapeles');
      } catch (err) {
        toast.error('No se pudo copiar el enlace');
      }
    }
  };

  const updateSettings = async (updates: Partial<UserSettings>) => {
    if (!user) return;
    try {
      const { setDoc } = await import('firebase/firestore');
      await setDoc(doc(db, 'settings', user.uid), { ...userSettings, ...updates, userId: user.uid }, { merge: true });
    } catch (err) {
      console.error(err);
      toast.error('Error al guardar ajustes');
    }
  };

  const fetchStorageStats = async () => {
    try {
      const res = await fetch('/api/storage-stats');
      const data = await res.json();
      setStorageStats(data);
    } catch (err) {
      console.error('Error fetching storage stats:', err);
    }
  };

  const triggerAutoCleanup = async () => {
    if (!dbDownloads.length || !userSettings?.storageLimitGB) return;
    
    const limitBytes = userSettings.storageLimitGB * 1024 * 1024 * 1024;
    if (!storageStats || storageStats.totalSize <= limitBytes) return;

    // Sort by createdAt (oldest first)
    const sorted = [...dbDownloads].sort((a, b) => {
      const dateA = (a as any).createdAt?.seconds || 0;
      const dateB = (b as any).createdAt?.seconds || 0;
      return dateA - dateB;
    });

    // Delete at least 10% or until below limit
    const targetSize = limitBytes * 0.9;
    const toDelete = [];
    let currentTotal = storageStats.totalSize;

    for (const dl of sorted) {
      if (currentTotal <= targetSize) break;
      toDelete.push(dl);
      // Estimation of size is tricky without it in firestore, but we can try
      // For now let's just delete the 5 oldest if limit is hit
      if (toDelete.length >= 5) break; 
    }

    if (toDelete.length > 0) {
      toast.info(`Auto-Limpieza: Eliminando ${toDelete.length} archivos antiguos...`);
      try {
        const res = await fetch('/api/delete-bulk', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ 
            files: toDelete.map(d => ({ folder: d.folder, filename: d.filename }))
          })
        });

        if (res.ok) {
          for (const dl of toDelete) {
            await deleteDoc(doc(db, 'downloads', dl.id));
          }
          fetchStorageStats();
        }
      } catch (err) {
        console.error('Auto cleanup error:', err);
      }
    }
  };

  useEffect(() => {
    fetchStorageStats();
    const interval = setInterval(fetchStorageStats, 30000); // Actualizar cada 30s
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (userSettings?.autoCleanupEnabled && storageStats) {
      const limitBytes = (userSettings.storageLimitGB || 5) * 1024 * 1024 * 1024;
      if (storageStats.totalSize > limitBytes) {
        triggerAutoCleanup();
      }
    }
  }, [storageStats, userSettings, dbDownloads]);

  const filteredDownloads = dbDownloads.filter(dl => {
    const matchesSearch = dl.title.toLowerCase().includes(searchQuery.toLowerCase()) || 
                          dl.tags?.some(t => t.toLowerCase().includes(searchQuery.toLowerCase()));
    const matchesFolder = currentFolder ? dl.folder === currentFolder : true;
    return matchesSearch && matchesFolder;
  });

  const deleteFolder = async (folderName: string) => {
    if (folderName === 'General') {
      toast.error('No se puede eliminar la carpeta General');
      return;
    }
    if (!confirm(`¿Estás seguro de eliminar la carpeta "${folderName}" y todo su contenido? Esta acción no se puede deshacer.`)) return;

    try {
      const res = await fetch('/api/delete-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: folderName })
      });

      if (res.ok) {
        // Delete records from Firestore
        const records = dbDownloads.filter(d => d.folder === folderName);
        for (const record of records) {
          await deleteDoc(doc(db, 'downloads', record.id));
        }
        if (currentFolder === folderName) setCurrentFolder(null);
        toast.success(`Carpeta "${folderName}" eliminada`);
        fetchStorageStats();
      }
    } catch (err) {
      console.error(err);
      toast.error('Error al eliminar la carpeta');
    }
  };

  const uniqueFolders = Array.from(new Set(dbDownloads.map(d => d.folder)));

  if (!user) {
    return (
      <div className="h-screen bg-bento-bg flex flex-col items-center justify-center p-6 text-center">
        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="max-w-md w-full bento-card p-12 space-y-8"
        >
          <div className="w-20 h-20 bg-gradient-to-br from-violet-600 to-indigo-600 rounded-3xl flex items-center justify-center mx-auto shadow-2xl shadow-indigo-500/50">
            <Download size={40} className="text-white drop-shadow-sm" />
          </div>
          <div className="space-y-4">
            <h1 className="text-4xl font-black tracking-tighter text-white">OmniMedia <span className="text-transparent bg-clip-text bg-gradient-to-r from-violet-400 to-indigo-400">Pro</span></h1>
            <p className="text-bento-dim text-sm font-medium">Organiza, etiqueta y navega. Todo en un solo lugar.</p>
          </div>
          <button 
            onClick={login}
            className="w-full h-14 bg-white text-black rounded-2xl font-bold flex items-center justify-center gap-3 hover:bg-gray-200 transition-all text-lg shadow-xl"
          >
            <LogIn size={20} />
            Iniciar con Google
          </button>
        </motion.div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-bento-bg text-bento-text font-sans flex flex-col overflow-hidden">
      <Toaster position="bottom-right" theme="dark" richColors />
      {/* Dynamic Header */}
      <header className="px-6 py-4 flex justify-between items-center border-b border-bento-border/50 backdrop-blur-md sticky top-0 z-40 bg-bento-bg/80">
        <div className="flex items-center gap-6">
          <div className="flex items-center gap-2 cursor-pointer group" onClick={() => setView('home')}>
            <div className="w-8 h-8 bg-gradient-to-br from-violet-600 to-indigo-600 rounded-lg flex items-center justify-center shadow-lg shadow-indigo-500/20 group-hover:scale-110 transition-transform">
              <Download size={16} fill="white" />
            </div>
            <h1 className="font-black tracking-tighter text-white text-lg">OMP</h1>
          </div>
          
          <nav className="flex items-center gap-1 p-1 bg-black/40 rounded-xl border border-bento-border text-bento-dim">
            <button 
              onClick={() => setView('home')}
              className={`px-4 py-1.5 rounded-lg text-xs font-bold transition-all ${view === 'home' ? 'bg-violet-600 text-white shadow-lg shadow-violet-500/20' : 'hover:text-white'}`}
            >
              Librería
            </button>
            <button 
              onClick={() => setView('browser')}
              className={`px-4 py-1.5 rounded-lg text-xs font-bold transition-all ${view === 'browser' ? 'bg-violet-600 text-white shadow-lg shadow-violet-500/20' : 'hover:text-white'}`}
            >
              Navegador
            </button>
            <button 
              onClick={() => setIsSettingsOpen(true)}
              className="p-1.5 hover:text-white transition-all ml-1"
              title="Ajustes"
            >
              <Settings size={14} />
            </button>
            <button 
              onClick={() => setIsMemoryOpen(true)}
              className="p-1.5 hover:text-white transition-all"
              title="Gestión de Memoria"
            >
              <Activity size={14} />
            </button>
          </nav>
        </div>

        <div className="flex items-center gap-4">
          <div className="relative group hidden md:block">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-bento-dim" size={14} />
            <input 
              type="text" 
              placeholder="Buscar por nombre o etiqueta..."
              className="bg-bento-card border border-bento-border rounded-full py-2 pl-10 pr-4 text-xs w-64 focus:w-80 transition-all focus:outline-none focus:ring-2 focus:ring-bento-accent/50"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
          <button onClick={() => signOut(auth)} className="text-[10px] items-center gap-2 uppercase tracking-widest text-bento-dim hover:text-white bg-bento-card border border-bento-border px-3 py-1.5 rounded-full flex transition-all">
            <img src={user.photoURL || ''} className="w-4 h-4 rounded-full" />
            <span>Salir</span>
          </button>
        </div>
      </header>

      {/* Main Content Areas */}
      <div className="flex-1 overflow-hidden relative">
        <AnimatePresence mode="wait">
          {view === 'home' ? (
            <motion.main 
              key="home"
              initial={{ opacity: 0, x: -20 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -20 }}
              className="h-full grid grid-cols-1 md:grid-cols-4 grid-rows-none md:grid-rows-4 gap-4 p-6 overflow-y-auto md:overflow-hidden"
            >
               {/* 1. Search/Download Unit */}
              <section className="bento-card p-6 md:col-span-3 md:row-span-1 bg-gradient-to-br from-bento-card to-[#1c1c21] flex flex-col justify-center">
                 <div className="flex items-center gap-2 text-[10px] font-bold text-bento-dim uppercase tracking-widest mb-3">
                    <Globe size={12} className="text-bento-accent" />
                    Nueva Descarga
                 </div>
                 <div className="flex gap-3">
                    <input 
                      type="text" 
                      placeholder="Pega el enlace para analizar..."
                      className="flex-1 bg-black/40 border border-bento-border rounded-xl px-4 py-3 text-sm focus:outline-none"
                      value={url}
                      onChange={(e) => setUrl(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && getInfo()}
                    />
                    <button 
                      onClick={() => getInfo()} 
                      disabled={loading || !url}
                      className="bg-bento-accent px-6 py-3 rounded-xl font-bold text-sm shadow-xl shadow-bento-accent/20 disabled:opacity-50"
                    >
                      {loading ? <Loader2 size={18} className="animate-spin" /> : 'Analizar'}
                    </button>
                 </div>
              </section>

              {/* 2. Analyzer / Info Unit */}
              <section className="bento-card p-6 md:col-span-2 md:row-span-2 relative overflow-hidden">
                <AnimatePresence mode="wait">
                  {info ? (
                    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="h-full flex flex-col">
                      <div className="flex justify-between items-center mb-4">
                        <span className="text-[10px] font-bold text-bento-dim uppercase tracking-widest">Resultado</span>
                        <button onClick={() => setInfo(null)} className="p-1 hover:bg-white/10 rounded-full text-bento-dim"><X size={14}/></button>
                      </div>
                      <div className="flex gap-4 mb-4">
                        <img src={info.thumbnail} className="w-24 h-24 rounded-xl object-cover border border-bento-border" referrerPolicy="no-referrer" />
                        <div className="flex-1">
                          <h3 className="text-sm font-bold line-clamp-2 mb-2">{info.title}</h3>
                          <div className="flex flex-wrap gap-1">
                            {info.formats.slice(0, 4).map((f, i) => (
                              <button key={i} onClick={() => setSelectedFormat(f)} className={`px-2 py-1 rounded-lg border text-[9px] font-bold transition-all ${selectedFormat === f ? 'border-bento-accent bg-bento-accent/20 text-white' : 'border-bento-border text-bento-dim hover:text-white'}`}>
                                {f.quality} • {f.extension}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                      <div className="mt-auto flex gap-2">
                        <button onClick={startDownload} disabled={downloading} className="flex-1 h-10 bg-white text-black font-bold rounded-xl text-xs flex items-center justify-center gap-2">
                          {downloading ? <Loader2 size={16} className="animate-spin"/> : <Download size={16}/>}
                          Descargar
                        </button>
                        <select 
                          className="px-3 bg-black/40 border border-bento-border rounded-xl text-[10px] font-bold"
                          value={currentFolder || ''}
                          onChange={(e) => setCurrentFolder(e.target.value)}
                        >
                          <option value="">Carpeta: General</option>
                          {uniqueFolders.map(f => <option key={f} value={f}>{f}</option>)}
                        </select>
                      </div>
                    </motion.div>
                  ) : (
                    <div className="h-full flex flex-col items-center justify-center text-center">
                      <div className="w-16 h-16 bg-bento-accent/10 rounded-full flex items-center justify-center mb-4">
                        <Play size={24} className="text-bento-accent" />
                      </div>
                      <p className="text-xs text-bento-dim font-medium max-w-[200px]">Copia un enlace para ver los detalles aquí</p>
                    </div>
                  )}
                </AnimatePresence>
              </section>

              {/* 3. Folders Unit */}
              <section className="bento-card p-6 md:col-start-3 md:row-start-2">
                <div className="flex justify-between items-center mb-4">
                  <span className="text-[10px] font-bold text-bento-dim uppercase tracking-widest">Mis Carpetas</span>
                  <button onClick={handleCreateFolder} className="text-bento-dim hover:text-white"><Plus size={14}/></button>
                </div>
                <div className="space-y-2 max-h-[140px] overflow-y-auto custom-scrollbar pr-1">
                  <button 
                    onClick={() => setCurrentFolder(null)}
                    className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-bold transition-all ${!currentFolder ? 'bg-bento-accent/20 text-bento-accent' : 'hover:bg-white/5 text-bento-dim'}`}
                  >
                    <HardDrive size={14}/> Todos
                  </button>
                  {uniqueFolders.map(f => (
                    <button 
                      key={f}
                      onClick={() => setCurrentFolder(f)}
                      className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-bold transition-all ${currentFolder === f ? 'bg-bento-accent/20 text-bento-accent' : 'hover:bg-white/5 text-bento-dim'}`}
                    >
                      <Folder size={14}/> {f}
                    </button>
                  ))}
                </div>
              </section>

              {/* 4. Files List / Grid (Right Side) */}
              <section className="bento-card p-6 md:col-start-4 md:row-span-4 flex flex-col overflow-hidden">
                <div className="flex items-center gap-2 text-[10px] font-bold text-bento-dim uppercase tracking-widest mb-6">
                   <Clock size={12} className="text-bento-accent" />
                   Recientes ({filteredDownloads.length})
                </div>
                <div className="flex-1 overflow-y-auto space-y-4 pr-1 custom-scrollbar">
                  <AnimatePresence>
                    {selectedIds.length > 0 && (
                      <motion.div 
                        initial={{ opacity: 0, y: -10 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -10 }}
                        className="p-3 bg-red-500/10 border border-red-500/20 rounded-2xl flex items-center justify-between"
                      >
                        <span className="text-[10px] font-bold text-red-500 uppercase">{selectedIds.length} seleccionados</span>
                        <div className="flex gap-2">
                          <button onClick={() => setSelectedIds([])} className="p-1 px-2 hover:bg-white/5 rounded-lg text-[10px] font-bold text-bento-dim">Cancelar</button>
                          <button onClick={deleteBulk} className="p-1 px-3 bg-red-500 rounded-lg text-[10px] font-bold text-white shadow-lg">Eliminar</button>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                  {filteredDownloads.reverse().map((dl, idx) => (
                    <motion.div 
                      layout
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      key={dl.id}
                      className={`p-3 rounded-2xl border transition-all group cursor-pointer relative ${
                        selectedIds.includes(dl.id) 
                        ? 'border-bento-accent bg-bento-accent/10' 
                        : 'border-bento-border bg-black/20 hover:bg-black/40'
                      }`}
                      onClick={() => setSelectedIds(prev => prev.length > 0 ? (prev.includes(dl.id) ? prev.filter(i => i !== dl.id) : [...prev, dl.id]) : (setActiveMedia(dl), setIsPlayerMinimized(false)))}
                    >
                      <div className="flex gap-3 mb-3">
                        <div className="w-10 h-10 bg-bento-bg rounded-lg flex items-center justify-center text-bento-accent relative">
                          {dl.type === 'video' ? <Video size={18}/> : <Music size={18}/>}
                          <div 
                            onClick={(e) => toggleSelect(e, dl.id)}
                            className={`absolute -top-1 -left-1 w-4 h-4 rounded-full border border-bento-border flex items-center justify-center transition-all ${
                              selectedIds.includes(dl.id) ? 'bg-bento-accent border-bento-accent' : 'bg-black opacity-0 group-hover:opacity-100'
                            }`}
                          >
                            <CheckCircle2 size={10} className="text-white" />
                          </div>
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-[11px] font-bold truncate pr-6 leading-tight">{dl.title}</p>
                          <p className="text-[10px] text-bento-dim lowercase font-mono">{dl.folder}</p>
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-1 mb-2">
                        {dl.tags?.map(t => (
                          <span key={t} className="px-1.5 py-0.5 bg-bento-accent/10 text-bento-accent text-[8px] font-bold rounded-md uppercase tracking-tighter">#{t}</span>
                        ))}
                      </div>
                      {!selectedIds.includes(dl.id) && (
                        <div className="flex justify-between items-center top-3 right-3 opacity-0 group-hover:opacity-100 transition-all absolute">
                           <button onClick={(e) => { e.stopPropagation(); deleteFile(dl); }} className="text-red-500/50 hover:text-red-500"><Trash2 size={12}/></button>
                        </div>
                      )}
                    </motion.div>
                  ))}
                  {filteredDownloads.length === 0 && (
                    <div className="h-full flex flex-col items-center justify-center text-center p-6 space-y-4">
                      <div className="w-12 h-12 bg-white/5 rounded-full flex items-center justify-center text-white/10">
                        <Search size={24}/>
                      </div>
                      <p className="text-[10px] text-bento-dim uppercase font-bold tracking-widest">Sin resultados</p>
                    </div>
                  )}
                </div>
              </section>

              {/* 5. Stats Unit / Active Downloads Queue */}
              <section className="bento-card p-6 md:col-span-3">
                <div className="flex flex-col h-full justify-center">
                  {Object.keys(activeDownloads).length > 0 ? (
                    <div className="space-y-6">
                      {Object.entries(activeDownloads).map(([id, dl]: [string, any]) => {
                        const isTurbo = dl.speed > 2.5;
                        return (
                          <div key={id} className="relative overflow-hidden p-[1px] rounded-[26px] bg-gradient-to-r from-violet-600/50 via-indigo-500/50 to-fuchsia-500/50 shadow-2xl">
                             <div className="relative bg-bento-bg/90 backdrop-blur-2xl p-5 rounded-[25px] border border-white/5">
                                <div className="flex justify-between items-center mb-4">
                                  <div className="flex items-center gap-4">
                                     <div className="relative group">
                                        <img src={dl.thumbnail} className="w-12 h-12 rounded-xl object-cover border border-white/10 shadow-lg group-hover:scale-110 transition-transform" />
                                        <div className={`absolute -top-1 -right-1 w-4 h-4 rounded-full flex items-center justify-center text-[8px] border-2 border-bento-bg ${isTurbo ? 'bg-orange-500 text-white animate-bounce' : 'bg-violet-600 text-white'}`}>
                                          {isTurbo ? '⚡' : '↓'}
                                        </div>
                                     </div>
                                     <div>
                                        <p className="text-xs font-bold text-white uppercase tracking-tight truncate max-w-[180px] md:max-w-xs">{dl.title}</p>
                                        <div className="flex items-center gap-3">
                                          <div className="flex items-center gap-1.5 px-2 py-0.5 bg-violet-500/10 rounded-full border border-violet-500/20">
                                            <Activity size={10} className="text-violet-400 animate-pulse" />
                                            <span className="text-[9px] font-black uppercase tracking-tighter text-violet-400">{dl.speed} MB/S</span>
                                          </div>
                                          <span className="text-[9px] font-bold uppercase tracking-widest text-bento-dim">{dl.remaining}s restantes</span>
                                        </div>
                                     </div>
                                  </div>
                                  <div className="text-right">
                                    <p className={`text-xl font-black italic tracking-tighter ${isTurbo ? 'text-orange-500 animate-pulse shadow-orange-500/20' : 'text-violet-400'}`}>
                                      {dl.percent}%
                                    </p>
                                  </div>
                                </div>
                                <div className="relative w-full h-3 bg-white/5 rounded-full overflow-hidden border border-white/5 shadow-inner">
                                   <motion.div 
                                     initial={{ width: 0 }}
                                     animate={{ width: `${dl.percent}%` }}
                                     transition={{ type: "spring", stiffness: 50 }}
                                     className={`h-full relative ${isTurbo ? 'bg-gradient-to-r from-orange-500 via-yellow-400 to-orange-500 animate-shimmer' : 'bg-gradient-to-r from-violet-600 via-indigo-400 to-fuchsia-500 anim-gradient'}`}
                                     style={{ backgroundSize: '200% 100%' }}
                                   >
                                      <div className="absolute inset-0 bg-white/20 animate-pulse" />
                                   </motion.div>
                                   {isTurbo && (
                                     <div className="absolute inset-0 pointer-events-none overflow-hidden rounded-full">
                                        <div className="w-full h-full bg-orange-500/10 blur-sm animate-pulse" />
                                     </div>
                                   )}
                                </div>
                             </div>
                             {isTurbo && (
                               <div className="absolute -right-4 -top-4 w-24 h-24 bg-orange-500/20 blur-3xl rounded-full" />
                             )}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-8">
                      <div className="flex flex-col">
                        <span className="text-2xl font-black tracking-tighter text-white">{filteredDownloads.length}</span>
                        <span className="text-[10px] font-bold text-bento-dim uppercase tracking-widest">Archivos</span>
                      </div>
                      <div className="flex flex-col">
                        <span className="text-2xl font-black tracking-tighter text-white">{uniqueFolders.length}</span>
                        <span className="text-[10px] font-bold text-bento-dim uppercase tracking-widest">Categorías</span>
                      </div>
                      <div className="md:col-span-2 flex items-center justify-end gap-3 border-l border-bento-border/50 pl-8">
                         <div className="text-right">
                            <p className="text-[10px] font-bold text-bento-accent uppercase">Estado de cuenta</p>
                            <p className="text-xs text-white/60 font-medium">Sincronizado con Cloud</p>
                         </div>
                         <div className="w-10 h-10 bg-green-500/20 rounded-full flex items-center justify-center text-green-500">
                            <CheckCircle2 size={20} />
                         </div>
                      </div>
                    </div>
                  )}
                </div>
              </section>
            </motion.main>
          ) : (
            <motion.div 
              key="browser"
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.98 }}
              className="h-full flex flex-col p-6 space-y-4"
            >
              <div className="bento-card p-4 flex gap-4 items-center">
                <div className="flex gap-2 text-bento-dim">
                  <button className="p-2 hover:bg-white/5 rounded-lg"><ArrowLeft size={16}/></button>
                  <button className="p-2 hover:bg-white/5 rounded-lg"><ArrowRight size={16}/></button>
                  <button onClick={() => setBrowserUrl(browserInput)} className="p-2 hover:bg-white/5 rounded-lg"><RotateCw size={16}/></button>
                </div>
                <div className="flex-1 relative">
                  <input 
                    type="text"
                    value={browserInput}
                    onChange={(e) => setBrowserInput(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && setBrowserUrl(browserInput)}
                    className="w-full bg-black/40 border border-bento-border rounded-xl py-2 px-4 text-xs focus:outline-none focus:ring-1 focus:ring-violet-500"
                  />
                  <Globe className="absolute right-4 top-1/2 -translate-y-1/2 text-bento-dim" size={12} />
                </div>
                <button 
                  onClick={async () => { 
                    await getInfo(browserUrl);
                    setIsConfirmDownloadOpen(true);
                  }}
                  disabled={loading}
                  className="bg-gradient-to-r from-violet-600 to-indigo-600 px-6 py-2.5 rounded-xl text-xs font-black uppercase tracking-tighter flex items-center gap-2 shadow-lg shadow-indigo-500/30 hover:shadow-indigo-500/50 transition-all hover:scale-105 active:scale-95 disabled:opacity-50"
                >
                  {loading ? <Loader2 className="animate-spin" size={14} /> : <Download size={14} />}
                  <span>Descargar</span>
                </button>
              </div>
              <div className="flex-1 bento-card overflow-hidden bg-white rounded-2xl relative">
                <iframe 
                  src={browserUrl} 
                  className="w-full h-full border-none" 
                  title="App Browser" 
                />
                
                {/* Floating Download Action Button */}
                <motion.button
                  whileHover={{ scale: 1.1 }}
                  whileTap={{ scale: 0.9 }}
                  onClick={async () => {
                    await getInfo(browserUrl);
                    setIsConfirmDownloadOpen(true);
                  }}
                  disabled={loading}
                  className="absolute bottom-8 right-8 w-16 h-16 bg-gradient-to-br from-violet-600 to-indigo-600 rounded-full flex items-center justify-center text-white shadow-2xl shadow-indigo-500/50 border border-white/20 z-10 group"
                  title="Descargar Contenido"
                >
                  <div className="absolute inset-0 bg-white/20 rounded-full animate-ping group-hover:block hidden" />
                  {loading ? <Loader2 className="animate-spin" size={28} /> : <Download size={28} />}
                </motion.button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Global Player Overlay */}
      <AnimatePresence>
        {activeMedia && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className={`fixed inset-0 z-50 flex ${isPlayerMinimized ? 'items-end justify-end p-6' : 'items-center justify-center bg-black/90 p-4 md:p-12 backdrop-blur-xl'} pointer-events-none transition-all duration-500`}
          >
            <motion.div 
              layout
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.8 }}
              className={`relative w-full bento-card overflow-hidden bento-glow shadow-2xl pointer-events-auto ${isPlayerMinimized ? 'max-w-xs' : 'max-w-4xl'}`}
            >
              <div className={`absolute z-10 flex gap-2 ${isPlayerMinimized ? 'top-2 right-2 scale-75 origin-top-right' : 'top-6 right-6'}`}>
                <button onClick={() => shareMedia(activeMedia)} className="w-10 h-10 bg-black/40 hover:bg-black/60 backdrop-blur-md rounded-full flex items-center justify-center text-white transition-all border border-bento-border" title="Compartir">
                  <Share2 size={18} />
                </button>
                <button onClick={() => addTag(activeMedia)} className="w-10 h-10 bg-black/40 hover:bg-black/60 backdrop-blur-md rounded-full flex items-center justify-center text-white transition-all border border-bento-border">
                  <Tag size={18} />
                </button>
                <button 
                  onClick={() => setIsPlayerMinimized(!isPlayerMinimized)} 
                  className="w-10 h-10 bg-black/40 hover:bg-black/60 backdrop-blur-md rounded-full flex items-center justify-center text-white transition-all border border-bento-border"
                  title={isPlayerMinimized ? "Maximizar" : "Minimizar"}
                >
                  {isPlayerMinimized ? <Maximize2 size={18} /> : <Minimize2 size={18} />}
                </button>
                <button onClick={() => setActiveMedia(null)} className="w-10 h-10 bg-black/40 hover:bg-black/60 backdrop-blur-md rounded-full flex items-center justify-center text-white transition-all border border-bento-border">
                  <X size={18} />
                </button>
              </div>
              <div className="flex flex-col h-full bg-[#121214]">
                <div className={`${isPlayerMinimized ? 'aspect-video w-full' : 'aspect-video'} bg-black flex items-center justify-center`}>
                  {activeMedia.type === 'video' ? (
                    <video src={activeMedia.path} controls autoPlay className="w-full h-full" />
                  ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center gap-4 py-8 bg-gradient-to-br from-[#18181b] to-black">
                      <div className={`${isPlayerMinimized ? 'w-16 h-16' : 'w-32 h-32'} bg-white/5 rounded-full flex items-center justify-center relative shadow-2xl`}>
                        <Music size={isPlayerMinimized ? 20 : 40} className="text-bento-accent" />
                      </div>
                      {!isPlayerMinimized && <audio src={activeMedia.path} controls autoPlay className="w-full max-w-md filter invert hue-rotate-180" />}
                      {isPlayerMinimized && <audio src={activeMedia.path} autoPlay className="hidden" />}
                    </div>
                  )}
                </div>
                {!isPlayerMinimized && (
                  <div className="p-8 border-t border-bento-border">
                    <div className="flex justify-between items-start">
                      <div>
                         <p className="text-[10px] uppercase font-mono tracking-widest text-bento-accent font-bold mb-1">Media Activo</p>
                         <h2 className="text-xl font-bold tracking-tight mb-4">{activeMedia.title}</h2>
                         <div className="flex gap-2">
                           {activeMedia.tags?.map(t => (
                             <span key={t} className="px-2 py-1 bg-white/5 border border-white/10 rounded-lg text-[10px] text-white/60 font-bold uppercase tracking-tighter">#{t}</span>
                           ))}
                         </div>
                      </div>
                      <div className="text-right">
                         <p className="text-[10px] uppercase text-bento-dim mb-1">Carpeta</p>
                         <div className="flex items-center gap-2 justify-end text-sm font-bold">
                            <Folder size={14} className="text-bento-accent" />
                            {activeMedia.folder}
                         </div>
                      </div>
                    </div>
                  </div>
                )}
                {isPlayerMinimized && (
                  <div className="px-4 py-3 border-t border-white/5 bg-black/40">
                    <p className="text-[10px] font-bold text-white truncate">{activeMedia.title}</p>
                    <p className="text-[8px] uppercase tracking-widest text-bento-accent mt-0.5">Reproduciendo</p>
                  </div>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <style dangerouslySetInnerHTML={{ __html: `
        .custom-scrollbar::-webkit-scrollbar { width: 4px; }
        .custom-scrollbar::-webkit-scrollbar-track { background: transparent; }
        .custom-scrollbar::-webkit-scrollbar-thumb { background: #27272a; border-radius: 10px; }
        .custom-scrollbar::-webkit-scrollbar-thumb:hover { background: #3f3f46; }
      `}} />

      {/* Download Confirmation Modal */}
      <AnimatePresence>
        {isConfirmDownloadOpen && info && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 backdrop-blur-md p-4"
          >
            <motion.div 
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              className="w-full max-w-lg bento-card p-1 overflow-hidden"
            >
              <div className="bg-gradient-to-br from-violet-600/30 to-indigo-600/30 p-8 border-b border-white/10 backdrop-blur-2xl">
                <div className="flex justify-between items-start mb-6">
                  <div>
                    <h2 className="text-3xl font-black tracking-tighter text-white mb-1">Confirmar Descarga</h2>
                    <p className="text-[10px] uppercase font-bold text-violet-400 tracking-[0.3em]">Verificación de Medios</p>
                  </div>
                  <button onClick={() => setIsConfirmDownloadOpen(false)} className="text-white/20 hover:text-white transition-colors">
                    <X size={24} />
                  </button>
                </div>

                <div className="flex gap-6 items-center mb-8">
                  <img src={info.thumbnail} className="w-32 h-20 rounded-2xl object-cover shadow-2xl shadow-black/50 border border-white/10" referrerPolicy="no-referrer" />
                  <div className="flex-1 min-w-0">
                    <h3 className="text-sm font-bold text-white truncate mb-2">{info.title}</h3>
                    <div className="flex flex-wrap gap-2">
                      <span className="px-2 py-1 bg-bento-accent text-white text-[10px] font-bold rounded-lg uppercase tracking-tight">
                        {selectedFormat.quality}
                      </span>
                      <span className="px-2 py-1 bg-white/5 border border-white/10 text-white/40 text-[10px] font-bold rounded-lg uppercase tracking-tight">
                        {selectedFormat.extension}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4 mb-8">
                  <div className="p-4 rounded-2xl bg-white/5 border border-white/5">
                    <p className="text-[9px] uppercase font-bold text-bento-dim tracking-widest mb-1">Carpeta Destino</p>
                    <div className="flex items-center gap-2 text-white font-bold text-xs uppercase">
                      <Folder size={12} className="text-bento-accent" />
                      {currentFolder || 'General'}
                    </div>
                  </div>
                  <div className="p-4 rounded-2xl bg-white/5 border border-white/5">
                    <p className="text-[9px] uppercase font-bold text-bento-dim tracking-widest mb-1">Tamaño Estimado</p>
                    <div className="flex items-center gap-2 text-white font-bold text-xs">
                      <HardDrive size={12} className="text-bento-accent" />
                      {selectedFormat.size ? `${(parseInt(selectedFormat.size) / 1024 / 1024).toFixed(1)} MB` : 'N/A'}
                    </div>
                  </div>
                </div>

                {info.subtitles && info.subtitles.length > 0 && (
                  <div className="mb-8 p-4 bg-white/5 rounded-2xl border border-white/5">
                    <p className="text-[9px] uppercase font-bold text-bento-dim tracking-widest mb-3">Subtítulos Disponibles</p>
                    <div className="flex flex-wrap gap-2 max-h-32 overflow-y-auto pr-2 custom-scrollbar">
                      {info.subtitles.map(sub => (
                        <button 
                          key={sub.languageCode}
                          onClick={() => setSelectedSubs(prev => 
                            prev.includes(sub.languageCode) ? prev.filter(s => s !== sub.languageCode) : [...prev, sub.languageCode]
                          )}
                          className={`px-3 py-1.5 rounded-xl border text-[10px] font-bold transition-all ${selectedSubs.includes(sub.languageCode) ? 'border-bento-accent bg-bento-accent/10 text-white' : 'border-white/5 bg-white/5 text-white/40 hover:text-white'}`}
                        >
                          {sub.language}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex gap-4">
                  <button 
                    onClick={() => setIsConfirmDownloadOpen(false)}
                    className="flex-1 h-14 rounded-2xl border border-white/10 text-white font-bold text-sm hover:bg-white/5 transition-all"
                  >
                    Cancelar
                  </button>
                  <button 
                    onClick={executeDownload}
                    className="flex-1 h-14 rounded-2xl bg-white text-black font-bold text-sm hover:bg-gray-200 transition-all shadow-xl shadow-white/10 flex items-center justify-center gap-2"
                  >
                    <Download size={18} />
                    Iniciar Ahora
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Memory Management Modal */}
      <AnimatePresence>
        {isMemoryOpen && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          >
            <motion.div 
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              className="w-full max-w-lg bento-card p-8 bg-[#18181b]"
            >
              <div className="flex justify-between items-center mb-8">
                <div>
                  <h2 className="text-xl font-bold tracking-tight">Gestión de Memoria</h2>
                  <p className="text-[10px] text-bento-dim uppercase font-bold tracking-widest mt-1">Status del Almacenamiento Local</p>
                </div>
                <button onClick={() => setIsMemoryOpen(false)} className="text-bento-dim hover:text-white transition-colors">
                  <X size={20}/>
                </button>
              </div>

              {storageStats ? (
                <div className="space-y-8">
                  {/* Progress Bar Container */}
                  <div>
                    <div className="flex justify-between items-end mb-3">
                      <div>
                        <p className="text-[10px] font-bold text-bento-accent uppercase tracking-widest mb-1">Uso Total</p>
                        <p className="text-2xl font-black tracking-tighter">
                          {(storageStats.totalSize / 1024 / 1024).toFixed(1)} <span className="text-sm font-normal text-bento-dim">MB</span>
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-[10px] font-bold text-bento-dim uppercase">Límite Usuario: {userSettings?.storageLimitGB || 5} GB</p>
                        <p className="text-[8px] text-bento-dim uppercase font-bold">Máximo Sistema: {(storageStats.limit / 1024 / 1024 / 1024).toFixed(0)} GB</p>
                      </div>
                    </div>
                    <div className="h-3 w-full bg-white/5 rounded-full overflow-hidden border border-white/5">
                      <motion.div 
                        initial={{ width: 0 }}
                        animate={{ width: `${Math.min((storageStats.totalSize / ((userSettings?.storageLimitGB || 5) * 1024 * 1024 * 1024)) * 100, 100)}%` }}
                        className={`h-full bg-gradient-to-r ${storageStats.totalSize > (userSettings?.storageLimitGB || 5) * 1024 * 1024 * 1024 ? 'from-red-500 to-orange-400' : 'from-bento-accent to-blue-400'}`}
                      />
                    </div>
                  </div>

                  {/* Auto-Cleanup Controls */}
                  <div className="p-5 bg-white/5 rounded-2xl border border-white/10 space-y-4">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className={`p-2 rounded-lg ${userSettings?.autoCleanupEnabled ? 'bg-bento-accent/10 text-bento-accent' : 'bg-white/5 text-bento-dim'}`}>
                          <Layers size={18} />
                        </div>
                        <div>
                          <p className="text-xs font-bold text-white uppercase tracking-tight">Auto-Limpieza Inteligente</p>
                          <p className="text-[9px] text-bento-dim">Elimina lo más antiguo al superar el límite</p>
                        </div>
                      </div>
                      <button 
                        onClick={() => updateSettings({ autoCleanupEnabled: !userSettings?.autoCleanupEnabled })}
                        className={`w-12 h-6 rounded-full transition-all relative ${userSettings?.autoCleanupEnabled ? 'bg-bento-accent' : 'bg-white/10'}`}
                      >
                        <div className={`absolute top-1 w-4 h-4 rounded-full bg-white transition-all ${userSettings?.autoCleanupEnabled ? 'right-1' : 'left-1'}`} />
                      </button>
                    </div>

                    {userSettings?.autoCleanupEnabled && (
                      <div className="pt-2">
                        <div className="flex justify-between items-center mb-2">
                          <p className="text-[10px] font-bold text-bento-dim uppercase tracking-widest">Umbral: {userSettings?.storageLimitGB || 5} GB</p>
                        </div>
                        <input 
                          type="range" 
                          min="1" 
                          max="5" 
                          step="0.5"
                          value={userSettings?.storageLimitGB || 5}
                          onChange={(e) => updateSettings({ storageLimitGB: parseFloat(e.target.value) })}
                          className="w-full h-1.5 bg-white/10 rounded-lg appearance-none cursor-pointer accent-bento-accent"
                        />
                      </div>
                    )}
                  </div>

                  {/* Folder Breakdown */}
                  <div>
                    <p className="text-[10px] font-bold text-bento-accent uppercase tracking-widest mb-4">Desglose por Carpetas</p>
                    <div className="space-y-3 max-h-60 overflow-y-auto pr-2 custom-scrollbar">
                      {storageStats.folderStats.length > 0 ? (
                        storageStats.folderStats.sort((a, b) => b.size - a.size).map(folder => (
                          <div key={folder.name} className="flex items-center justify-between p-4 bg-white/5 rounded-2xl border border-white/5 group hover:border-white/20 transition-all">
                            <div className="flex items-center gap-3">
                              <div className="w-10 h-10 rounded-xl bg-bento-accent/10 flex items-center justify-center text-bento-accent">
                                <Folder size={18} />
                              </div>
                              <div>
                                <p className="text-xs font-bold text-white uppercase tracking-tight">{folder.name}</p>
                                <p className="text-[9px] text-bento-dim">{(folder.size / 1024 / 1024).toFixed(1)} MB utilizados</p>
                              </div>
                            </div>
                            <div className="flex items-center gap-4">
                              <div className="hidden md:flex flex-col items-end gap-1">
                                <div className="h-1.5 w-16 bg-white/5 rounded-full overflow-hidden">
                                  <div 
                                    className="h-full bg-bento-accent/50" 
                                    style={{ width: `${Math.min((folder.size / storageStats.totalSize) * 100, 100)}%` }}
                                  />
                                </div>
                                <p className="text-[8px] text-bento-dim uppercase font-bold">
                                  {((folder.size / storageStats.totalSize) * 100).toFixed(0)}% del total
                                </p>
                              </div>
                              <button 
                                onClick={() => deleteFolder(folder.name)}
                                className="p-2 hover:bg-red-500/10 hover:text-red-500 text-bento-dim rounded-lg transition-all"
                                title="Eliminar Carpeta"
                              >
                                <Trash2 size={16} />
                              </button>
                            </div>
                          </div>
                        ))
                      ) : (
                        <div className="text-center py-8 opacity-40">
                          <HardDrive size={32} className="mx-auto mb-2" />
                          <p className="text-xs font-medium">No hay carpetas activas</p>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="p-4 bg-bento-accent/5 rounded-2xl border border-bento-accent/10 flex items-start gap-3">
                    <Activity size={16} className="text-bento-accent mt-0.5" />
                    <p className="text-[10px] leading-relaxed text-bento-dim">
                      OmniMedia Pro gestiona automáticamente la caché. Los archivos descargados persistirán hasta que decidas eliminarlos manualmente desde la biblioteca.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center py-12">
                  <Loader2 size={32} className="animate-spin text-bento-accent mb-4" />
                  <p className="text-xs text-bento-dim">Calculando espacio en disco...</p>
                </div>
              )}

              <button 
                onClick={() => setIsMemoryOpen(false)}
                className="w-full mt-8 h-12 bg-white text-black rounded-xl font-bold text-sm hover:bg-gray-200 transition-all"
              >
                Entendido
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Settings Modal */}
      <AnimatePresence>
        {isSettingsOpen && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          >
            <motion.div 
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              className="w-full max-w-md bento-card p-8 bg-[#18181b]"
            >
              <div className="flex justify-between items-center mb-6">
                <h2 className="text-xl font-bold tracking-tight">Ajustes del Sistema</h2>
                <button onClick={() => setIsSettingsOpen(false)} className="text-bento-dim hover:text-white"><X size={20}/></button>
              </div>
              
              <div className="space-y-6">
                <div className="flex items-center justify-between p-4 bg-white/5 rounded-2xl border border-white/10">
                   <div className="flex items-center gap-3">
                      {userSettings?.mode === 'light' ? <Sun size={20} className="text-yellow-500" /> : <Moon size={20} className="text-bento-accent" />}
                      <div>
                        <p className="text-xs font-bold text-white uppercase tracking-tight">Modo Visual</p>
                        <p className="text-[10px] text-bento-dim">Alterna entre tema claro y oscuro</p>
                      </div>
                   </div>
                   <button 
                     onClick={() => updateSettings({ mode: userSettings?.mode === 'light' ? 'dark' : 'light' })}
                     className={`w-12 h-6 rounded-full transition-all relative ${userSettings?.mode === 'light' ? 'bg-bento-accent' : 'bg-white/10'}`}
                   >
                     <div className={`absolute top-1 w-4 h-4 rounded-full bg-white transition-all ${userSettings?.mode === 'light' ? 'right-1' : 'left-1'}`} />
                   </button>
                </div>

                <div>
                  <div className="flex items-center gap-2 mb-3">
                    <Palette size={14} className="text-bento-accent" />
                    <p className="text-[10px] font-bold text-bento-accent uppercase tracking-widest">Color de Acento</p>
                  </div>
                  <div className="flex gap-3">
                    {[
                      '#3b82f6', // Default Blue
                      '#10b981', // Emerald
                      '#8b5cf6', // Violet
                      '#f59e0b', // Amber
                      '#ef4444', // Red
                      '#ec4899'  // Pink
                    ].map(color => (
                      <button 
                        key={color}
                        onClick={() => updateSettings({ accentColor: color })}
                        style={{ backgroundColor: color }}
                        className={`w-8 h-8 rounded-full border-2 transition-all ${userSettings?.accentColor === color ? 'border-white scale-125' : 'border-transparent hover:scale-110'}`}
                      />
                    ))}
                  </div>
                </div>

                <div>
                  <div className="flex items-center gap-2 mb-3">
                    <ImageIcon size={14} className="text-bento-accent" />
                    <p className="text-[10px] font-bold text-bento-accent uppercase tracking-widest">Imagen de Fondo</p>
                  </div>
                  <div className="grid grid-cols-4 gap-2">
                    {[
                      { id: 'none', url: '' },
                      { id: 'abstract', url: 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?auto=format&fit=crop&q=80' },
                      { id: 'space', url: 'https://images.unsplash.com/photo-1451187580459-43490279c0fa?auto=format&fit=crop&q=80' },
                      { id: 'minimal', url: 'https://images.unsplash.com/photo-1614850523296-e8c0a4ef322e?auto=format&fit=crop&q=80' }
                    ].map(img => (
                      <button 
                        key={img.id}
                        onClick={() => updateSettings({ bgImage: img.url })}
                        className={`aspect-video rounded-lg border-2 overflow-hidden transition-all ${userSettings?.bgImage === img.url ? 'border-bento-accent' : 'border-white/5 hover:border-white/20'}`}
                      >
                        {img.url ? (
                          <img src={img.url} className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                        ) : (
                          <div className="w-full h-full bg-black/40 flex items-center justify-center text-[10px] font-bold text-bento-dim">None</div>
                        )}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <p className="text-[10px] font-bold text-bento-accent uppercase tracking-widest mb-3">Calidad Preferida</p>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { id: 'highest', label: 'Máxima Calidad' },
                      { id: '1080p', label: '1080p (FHD)' },
                      { id: '720p', label: '720p (HD)' },
                      { id: 'audio', label: 'Solo Audio' }
                    ].map(q => (
                      <button 
                        key={q.id}
                        onClick={() => updateSettings({ defaultQuality: q.id })}
                        className={`p-3 rounded-xl border text-[11px] font-bold transition-all text-left ${userSettings?.defaultQuality === q.id ? 'border-bento-accent bg-bento-accent/10 text-white' : 'border-bento-border text-bento-dim hover:text-white'}`}
                      >
                        {q.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="p-4 bg-white/5 rounded-2xl border border-white/10">
                  <div className="flex items-center gap-3 mb-2">
                    <div className="w-8 h-8 rounded-full bg-green-500/20 flex items-center justify-center text-green-500">
                      <CheckCircle2 size={16} />
                    </div>
                    <div>
                      <p className="text-[10px] font-bold text-white tracking-tight uppercase">Sincronización Cloud</p>
                      <p className="text-[9px] text-white/40">Tus preferencias se guardan en tu perfil global.</p>
                    </div>
                  </div>
                </div>
              </div>

              <button 
                onClick={() => setIsSettingsOpen(false)}
                className="w-full mt-8 h-12 bg-white text-black rounded-xl font-bold text-sm hover:bg-gray-200 transition-all"
              >
                Cerrar
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
