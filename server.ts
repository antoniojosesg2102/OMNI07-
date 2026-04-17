import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';
import cors from 'cors';
import fs from 'fs-extra';
import ytdl from '@distube/ytdl-core';
import { Server } from 'socket.io';
import http from 'http';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DOWNLOADS_DIR = path.join(__dirname, 'downloads');
fs.ensureDirSync(DOWNLOADS_DIR);

async function startServer() {
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, {
    cors: {
      origin: "*",
      methods: ["GET", "POST"]
    }
  });

  const PORT = 3000;

  app.use(cors());
  app.use(express.json());

  // API to proxy browser requests
  app.get('/api/proxy', async (req, res) => {
    const { url } = req.query;
    if (!url) return res.status(400).send('URL is required');
    try {
      const response = await fetch(url as string);
      const text = await response.text();
      res.send(text);
    } catch (error) {
      res.status(500).send('Error proxying request');
    }
  });

  // API to get info about a URL
  app.post('/api/info', async (req, res) => {
    const { url } = req.body;
    try {
      if (ytdl.validateURL(url)) {
        const info = await ytdl.getInfo(url);
        res.json({
          title: info.videoDetails.title,
          thumbnail: info.videoDetails.thumbnails[0].url,
          formats: info.formats
            .filter(f => f.hasVideo || f.hasAudio)
            .map(f => ({
              quality: f.qualityLabel || (f.hasAudio ? 'Audio Only' : 'Unknown'),
              extension: f.container,
              url: f.url,
              hasVideo: f.hasVideo,
              hasAudio: f.hasAudio,
              itag: f.itag,
              size: f.contentLength
            })),
          subtitles: info.player_response.captions?.playerCaptionsTracklistRenderer?.captionTracks?.map((track: any) => ({
            language: track.name.simpleText,
            vssId: track.vssId,
            url: track.baseUrl,
            languageCode: track.languageCode
          })) || []
        });
      } else {
        res.status(400).json({ error: 'URL not supported currently' });
      }
    } catch (error) {
      console.error(error);
      res.status(500).json({ error: 'Failed to fetch info' });
    }
  });

  // API to download with progress
  app.post('/api/download', async (req, res) => {
    const { url, format, folder = '.', downloadId } = req.body;
    try {
      if (ytdl.validateURL(url)) {
        const info = await ytdl.getInfo(url);
        const sanitize = (s: string) => s.replace(/[^\w\s]/gi, '');
        const title = sanitize(info.videoDetails.title);
        const filename = `${title}.${format.extension || 'mp4'}`;
        const targetDir = path.join(DOWNLOADS_DIR, folder);
        fs.ensureDirSync(targetDir);
        const filePath = path.join(targetDir, filename);

        const writer = fs.createWriteStream(filePath);
        // Optimize performance with higher highWaterMark and dlChunkSize
        const stream = ytdl(url, { 
          quality: format.itag,
          highWaterMark: 1 << 25, // 32MB buffer
          dlChunkSize: 1024 * 1024 * 4 // 4MB chunks
        });
        
        stream.pipe(writer);

        let lastProgress = 0;
        let startTime = Date.now();

        stream.on('progress', (chunkLength, downloaded, total) => {
            const percent = (downloaded / total) * 100;
            const elapsed = (Date.now() - startTime) / 1000;
            const speed = downloaded / elapsed; // bytes per second
            const remaining = (total - downloaded) / speed; // seconds remaining

            if (percent - lastProgress > 1 || percent === 100) {
                lastProgress = percent;
                io.emit('downloadProgress', {
                    downloadId,
                    percent: Math.round(percent),
                    remaining: Math.round(remaining),
                    speed: Math.round(speed / 1024 / 1024 * 100) / 100 // MB/s
                });
            }
        });

        writer.on('finish', () => {
          res.json({ 
            success: true, 
            filename, 
            title: info.videoDetails.title,
            path: `/media/${folder}/${filename}`,
            type: format.hasVideo ? 'video' : 'audio'
          });
          io.emit('downloadComplete', { downloadId });
        });

        writer.on('error', (err) => {
          res.status(500).json({ error: err.message });
          io.emit('downloadError', { downloadId, error: err.message });
        });
      } else {
        res.status(400).json({ error: 'URL not supported' });
      }
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  // API to download subtitles
  app.post('/api/subtitle', async (req, res) => {
    const { subtitleUrl, title, folder = '.', languageCode } = req.body;
    try {
      const axios = (await import('axios')).default;
      const response = await axios.get(`${subtitleUrl}&fmt=vtt`);
      const sanitize = (s: string) => s.replace(/[^\w\s]/gi, '');
      const filename = `${sanitize(title)}_${languageCode}.vtt`;
      const targetDir = path.join(DOWNLOADS_DIR, folder);
      await fs.ensureDir(targetDir);
      const filePath = path.join(targetDir, filename);
      await fs.writeFile(filePath, response.data);
      
      res.json({ 
        success: true, 
        filename,
        path: `/media/${folder}/${filename}`
      });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  // API to get storage stats
  app.get('/api/storage-stats', async (req, res) => {
    try {
      const getDirSize = async (dirPath: string): Promise<number> => {
        const files = await fs.readdir(dirPath);
        const stats = files.map(file => fs.stat(path.join(dirPath, file)));
        const results = await Promise.all(stats);
        
        let size = 0;
        for (let i = 0; i < results.length; i++) {
          if (results[i].isDirectory()) {
            size += await getDirSize(path.join(dirPath, files[i]));
          } else {
            size += results[i].size;
          }
        }
        return size;
      };

      const folders = await fs.readdir(DOWNLOADS_DIR);
      const folderStats = [];
      let totalSize = 0;

      for (const folder of folders) {
        const folderPath = path.join(DOWNLOADS_DIR, folder);
        const stat = await fs.stat(folderPath);
        if (stat.isDirectory()) {
          const size = await getDirSize(folderPath);
          folderStats.push({ name: folder, size });
          totalSize += size;
        } else {
          totalSize += stat.size;
        }
      }

      // Also get system disk info (mocked or simple for this env)
      res.json({
        totalSize,
        folderStats,
        limit: 5 * 1024 * 1024 * 1024, // 5GB Soft Limit
      });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  // API to delete a folder recursively
  app.post('/api/delete-folder', async (req, res) => {
    const { name } = req.body;
    if (!name || name === '.') return res.status(400).json({ error: 'Cannot delete root folder' });
    try {
      const targetPath = path.join(DOWNLOADS_DIR, name);
      await fs.remove(targetPath);
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  // API to delete file
  app.post('/api/delete', async (req, res) => {
    const { folder, filename } = req.body;
    try {
      const filePath = path.join(DOWNLOADS_DIR, folder, filename);
      await fs.remove(filePath);
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  // API to delete multiple files
  app.post('/api/delete-bulk', async (req, res) => {
    const { files } = req.body; // Array of {folder, filename}
    try {
      for (const file of files) {
        const filePath = path.join(DOWNLOADS_DIR, file.folder, file.filename);
        await fs.remove(filePath);
      }
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  // API to create a folder
  app.post('/api/folders', async (req, res) => {
    const { name } = req.body;
    try {
      const targetPath = path.join(DOWNLOADS_DIR, name);
      await fs.ensureDir(targetPath);
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  // API to list folders and files
  app.get('/api/files', async (req, res) => {
    try {
      const files = await fs.readdir(DOWNLOADS_DIR, { withFileTypes: true });
      const tree = await Promise.all(files.map(async (file) => {
        if (file.isDirectory()) {
          const subFiles = await fs.readdir(path.join(DOWNLOADS_DIR, file.name));
          return { name: file.name, type: 'directory', children: subFiles };
        }
        return { name: file.name, type: 'file' };
      }));
      res.json(tree);
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  // Serve downloads
  app.use('/media', express.static(DOWNLOADS_DIR));

  // Vite middleware
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
