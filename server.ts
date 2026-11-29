import 'dotenv/config';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import { createApiRouter } from './server/routes/api.ts';
import { startCacheCleanupScheduler } from './server/utils/cache.ts';

async function startServer(): Promise<void> {
  const app = express();
  const port = Number(process.env.PORT) || 3000;
  const isProd = process.env.NODE_ENV === 'production';

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));

  // Basic security headers
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // Start 24-hour automatic cache cleanup job
  startCacheCleanupScheduler();

  // Root healthcheck endpoint for Render / Railway / Docker
  app.get('/health', (_req, res) => {
    res.status(200).type('text/plain').send('OK');
  });

  // Mount API routes
  app.use('/api', createApiRouter());

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir, { index: false }));
    app.get('*', (req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        const configuredBase = process.env.APP_URL?.trim().replace(/\/+$/, '');
        const reqOrigin = req.get('host') ? `${req.protocol}://${req.get('host')}` : '';
        const baseUrl = configuredBase && configuredBase !== 'MY_APP_URL' ? configuredBase : reqOrigin;
        if (baseUrl) {
          const html = fs
            .readFileSync(indexHtml, 'utf8')
            .replace(
              /https:\/\/ais-dev-qbay7oogycx7lxqptc3rud-345447895025\.europe-west2\.run\.app/g,
              baseUrl,
            );
          res.type('html').send(html);
        } else {
          res.sendFile(indexHtml);
        }
      } else {
        res.status(503).send('Build artifacts not found. Run npm run build first.');
      }
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`APK Hub server running on http://0.0.0.0:${port} (${isProd ? 'production' : 'development'})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start APK Hub server:', err);
  process.exit(1);
});
