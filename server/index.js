require('./env') // 必须最先执行：后续模块在加载时就会读取 process.env

const express = require('express')
const cors = require('cors')
const path = require('path')
const fs = require('fs')
const authRoutes = require('./routes/auth')
const dataRoutes = require('./routes/data')
const settingsRoutes = require('./routes/settings')
const predictRoutes = require('./routes/predict')
const aiRoutes = require('./routes/ai')
const iotRoutes = require('./routes/iot')
const overviewRoutes = require('./routes/overview')
const { auditMiddleware } = require('./middleware/audit')
const { desensitizeMiddleware } = require('./middleware/desensitize')

require('./db')

const app = express()

/**
 * 进程内固定窗口限流：/api 下每个 IP 每分钟 300 次。
 * 这个服务是给单个养老院内网用的，不做分布式限流；目的是拦住
 * 「拿一个 token 扫全表 / 暴力试密码」这类脚本流量（CodeQL js/missing-rate-limiting）。
 */
const RATE_WINDOW_MS = 60 * 1000
const RATE_MAX = Number(process.env.RATE_LIMIT_PER_MINUTE || 300)
const rateHits = new Map()
app.use('/api', (req, res, next) => {
  const now = Date.now()
  const key = req.ip || req.socket.remoteAddress || 'unknown'
  const rec = rateHits.get(key)
  if (!rec || now - rec.start >= RATE_WINDOW_MS) {
    rateHits.set(key, { start: now, count: 1 })
  } else if (++rec.count > RATE_MAX) {
    res.set('Retry-After', String(Math.ceil((rec.start + RATE_WINDOW_MS - now) / 1000)))
    return res.status(429).json({ code: 429, message: '请求过于频繁，请稍后重试' })
  }
  next()
})
// 定期清理过期的窗口记录，避免 Map 无限增长
setInterval(() => {
  const now = Date.now()
  for (const [key, rec] of rateHits) if (now - rec.start >= RATE_WINDOW_MS) rateHits.delete(key)
}, RATE_WINDOW_MS).unref()
const PORT = process.env.PORT || 3001

const allowedOrigins = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://152.136.36.198',
  'http://localhost:3001'
]

app.use(cors({
  origin: (origin, cb) => {
    if (!origin || allowedOrigins.includes(origin)) return cb(null, true)
    cb(null, false)
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization']
}))
app.use(express.json({ limit: '10mb' }))
app.use(express.urlencoded({ extended: true }))
app.use('/uploads', express.static(path.join(__dirname, 'uploads')))

app.use(desensitizeMiddleware)

app.use('/api/auth', authRoutes)
app.use('/api/data', dataRoutes)
app.use('/api/settings', settingsRoutes)
app.use('/api/predict', predictRoutes)
app.use('/api/ai', aiRoutes)
app.use('/api/iot', iotRoutes)
app.use('/api/overview', overviewRoutes)

app.use(auditMiddleware)

app.get('/api/health', (_req, res) => {
  res.json({ code: 0, message: 'kangyang server ok', time: new Date().toISOString() })
})

// 审计日志查询接口
const { auth, requireRole } = require('./middleware/auth')
app.get('/api/audit/logs', auth(), requireRole('admin'), (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50))
  const rows = require('./db').prepare(
    'SELECT * FROM audit_log ORDER BY id DESC LIMIT ?'
  ).all(limit)
  res.json({ code: 0, data: rows })
})

app.use((err, _req, res, _next) => {
  console.error(err)
  res.status(500).json({ code: 500, message: err.message || '服务器错误' })
})

app.listen(PORT, () => {
  console.log(`康养数字孪生 API running at http://localhost:${PORT}`)
})
