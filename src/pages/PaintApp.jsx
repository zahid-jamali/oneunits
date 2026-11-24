import { useRef, useEffect, useState, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { usePaint } from '../context/PaintContext'
import { usePrivacy } from '../context/PrivacyContext'

const COLORS = [
  '#000000', '#ffffff', '#808080', '#ff0000', '#ff7f00', '#ffd400', '#00c853',
  '#00b8d4', '#2962ff', '#6200ea', '#d500f9', '#ff4081', '#8b4513', '#2e8b57',
]
const SECRET_ZONE = 50
const SECRET_TAPS = 3
const SECRET_WINDOW_MS = 1000
const MAX_UNDO = 25

// Survives route changes so the drawing isn't lost when navigating away
let lastSnapshot = null

export default function PaintApp() {
  const navigate = useNavigate()
  const { unlock } = usePrivacy()
  const {
    tool, setTool, brushSize, setBrushSize, brushColor, setBrushColor,
    opacity, setOpacity, drawings, addDrawing, deleteDrawing,
  } = usePaint()

  const canvasRef = useRef(null)
  const ctxRef = useRef(null)
  const drawingRef = useRef(false)
  const lastPointRef = useRef(null)
  const undoRef = useRef([])
  const tapsRef = useRef([])

  const [showTools, setShowTools] = useState(true)
  const [showGallery, setShowGallery] = useState(false)
  const [canUndo, setCanUndo] = useState(false)
  const [toast, setToast] = useState('')

  const flash = (msg) => {
    setToast(msg)
    setTimeout(() => setToast(''), 1800)
  }

  // ---- Canvas setup & resize (keeps existing content) ----
  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas.getContext('2d')
    ctxRef.current = ctx

    let initialized = false
    const fit = () => {
      const dpr = window.devicePixelRatio || 1
      const { width, height } = canvas.getBoundingClientRect()
      const prev = initialized ? canvas.toDataURL() : lastSnapshot
      initialized = true
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, width, height)
      if (prev) {
        const img = new Image()
        img.onload = () => {
          const scale = window.devicePixelRatio || 1
          ctx.drawImage(img, 0, 0, img.width / scale, img.height / scale)
        }
        img.src = prev
      }
    }

    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [])

  // Remember the drawing so it survives leaving and coming back to this page
  const snapshot = () => { lastSnapshot = canvasRef.current.toDataURL() }

  const pointFrom = (e) => {
    const rect = canvasRef.current.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top, w: rect.width }
  }

  // ---- Secret gesture: triple-tap the top-right 50x50 area within 1s ----
  const checkSecretTap = (p) => {
    const inZone = p.x >= p.w - SECRET_ZONE && p.y <= SECRET_ZONE
    if (!inZone) {
      tapsRef.current = []
      return false
    }
    const now = Date.now()
    tapsRef.current = [...tapsRef.current.filter((t) => now - t < SECRET_WINDOW_MS), now]
    if (tapsRef.current.length >= SECRET_TAPS) {
      tapsRef.current = []
      unlock()
      navigate('/secret')
    }
    return true
  }

  const pushUndo = () => {
    const canvas = canvasRef.current
    undoRef.current.push(ctxRef.current.getImageData(0, 0, canvas.width, canvas.height))
    if (undoRef.current.length > MAX_UNDO) undoRef.current.shift()
    setCanUndo(true)
  }

  const handlePointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return
    const p = pointFrom(e)
    if (checkSecretTap(p)) return // taps in the corner never draw

    e.currentTarget.setPointerCapture?.(e.pointerId)
    pushUndo()
    const ctx = ctxRef.current
    ctx.save()
    ctx.globalAlpha = tool === 'eraser' ? 1 : opacity
    ctx.strokeStyle = tool === 'eraser' ? '#ffffff' : brushColor
    ctx.fillStyle = ctx.strokeStyle
    ctx.lineWidth = tool === 'eraser' ? brushSize * 2.5 : brushSize
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    // Dot for single taps
    ctx.beginPath()
    ctx.arc(p.x, p.y, ctx.lineWidth / 2, 0, Math.PI * 2)
    ctx.fill()
    drawingRef.current = true
    lastPointRef.current = p
  }

  const handlePointerMove = (e) => {
    if (!drawingRef.current) return
    const ctx = ctxRef.current
    const events = e.nativeEvent.getCoalescedEvents?.() || [e.nativeEvent]
    for (const ev of events) {
      const p = pointFrom(ev)
      const last = lastPointRef.current
      ctx.beginPath()
      ctx.moveTo(last.x, last.y)
      ctx.lineTo(p.x, p.y)
      ctx.stroke()
      lastPointRef.current = p
    }
  }

  const handlePointerUp = () => {
    if (!drawingRef.current) return
    drawingRef.current = false
    ctxRef.current.restore()
    snapshot()
  }

  // ---- Actions ----
  const undo = () => {
    const snap = undoRef.current.pop()
    if (snap) ctxRef.current.putImageData(snap, 0, 0)
    snapshot()
    setCanUndo(undoRef.current.length > 0)
  }

  const clearCanvas = () => {
    pushUndo()
    const canvas = canvasRef.current
    const ctx = ctxRef.current
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.restore()
    snapshot()
  }

  const saveDrawing = useCallback(async () => {
    const data = canvasRef.current.toDataURL('image/png')
    const link = document.createElement('a')
    link.download = `paint-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.png`
    link.href = data
    link.click()
    await addDrawing(data)
    flash('Saved to gallery')
  }, [addDrawing])

  const openDrawing = (drawing) => {
    pushUndo()
    const canvas = canvasRef.current
    const ctx = ctxRef.current
    const img = new Image()
    img.onload = () => {
      ctx.save()
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
      ctx.restore()
      snapshot()
    }
    img.src = drawing.imageData
    setShowGallery(false)
  }

  // Keyboard shortcut: Ctrl/Cmd+Z
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        undo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className="h-full w-full relative overflow-hidden canvas-touch bg-white">
      <canvas
        ref={canvasRef}
        className="absolute inset-0 w-full h-full draw-cursor"
        style={{ touchAction: 'none' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onContextMenu={(e) => e.preventDefault()}
      />

      {/* Show-toolbar button when hidden */}
      {!showTools && (
        <button
          onClick={() => setShowTools(true)}
          className="fixed bottom-4 left-1/2 -translate-x-1/2 z-10 px-4 py-2 rounded-full bg-paint-toolbar/90 text-paint-text text-sm shadow-lg border border-paint-border"
        >
          Show tools
        </button>
      )}

      {/* Bottom Toolbar */}
      <div
        className={`fixed bottom-0 left-0 right-0 z-10 transition-transform duration-300 ${
          showTools ? 'translate-y-0' : 'translate-y-full'
        }`}
      >
        <div className="bg-paint-toolbar/95 backdrop-blur border-t border-paint-border px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="flex items-center justify-between gap-2 mb-3 overflow-x-auto scrollbar-hide">
            <div className="flex items-center gap-2">
              <ToolButton label="Brush" active={tool === 'brush'} onClick={() => setTool('brush')}
                d="M9.53 16.122a3 3 0 00-5.78 1.128 2.25 2.25 0 01-2.4 2.245 4.5 4.5 0 008.4-2.245c0-.399-.078-.78-.22-1.128zm0 0a15.998 15.998 0 003.388-1.62m-5.043-.025a15.994 15.994 0 011.622-3.395m3.42 3.42a15.995 15.995 0 004.764-4.648l3.876-5.814a1.151 1.151 0 00-1.597-1.597L14.146 6.32a15.996 15.996 0 00-4.649 4.763m3.42 3.42a6.776 6.776 0 00-3.42-3.42" />
              <ToolButton label="Eraser" active={tool === 'eraser'} onClick={() => setTool('eraser')}
                d="M5.505 11.41l.53.53-.53-.53zM3 14.952h-.75H3zM9.048 21v.75V21zM11.41 5.505l-.53-.53.53.53zm1.831 12.34a.75.75 0 001.06-1.061l-1.06 1.06zM7.216 9.697a.75.75 0 10-1.06 1.061l1.06-1.06zm10.749 2.362l-5.905 5.905 1.06 1.06 5.905-5.904-1.06-1.06zm-11.93-.12l5.905-5.905-1.06-1.06-5.905 5.904 1.06 1.06zm0 6.025c-.85-.85-1.433-1.436-1.812-1.933-.367-.481-.473-.79-.473-1.08h-1.5c0 .749.312 1.375.78 1.99.455.596 1.125 1.263 1.945 2.083l1.06-1.06zm-1.06-7.086c-.82.82-1.49 1.488-1.945 2.084-.468.614-.78 1.24-.78 1.99h1.5c0-.29.106-.6.473-1.08.38-.498.962-1.083 1.812-1.933l-1.06-1.061zm7.085 7.086c-.85.85-1.435 1.433-1.933 1.813-.48.366-.79.472-1.08.472v1.5c.75 0 1.376-.312 1.99-.78.596-.455 1.264-1.125 2.084-1.945l-1.06-1.06zm-7.085 1.06c.82.82 1.487 1.49 2.084 1.945.614.468 1.24.78 1.989.78v-1.5c-.29 0-.599-.106-1.08-.473-.497-.38-1.083-.962-1.933-1.812l-1.06 1.06zm12.99-12.99c.85.85 1.433 1.436 1.813 1.933.366.481.472.79.472 1.08h1.5c0-.749-.312-1.375-.78-1.99-.455-.596-1.125-1.263-1.945-2.083l-1.06 1.06zm1.06 7.086c.82-.82 1.49-1.488 1.945-2.084.468-.614.78-1.24.78-1.99h-1.5c0 .29-.106.6-.473 1.08-.38.498-.962 1.083-1.812 1.933l1.06 1.06zm0-8.146c-.82-.82-1.487-1.49-2.084-1.945-.614-.468-1.24-.78-1.989-.78v1.5c.29 0 .599.106 1.08.473.497.38 1.083.962 1.933 1.812l1.06-1.06zm-7.085 1.06c.85-.85 1.435-1.433 1.933-1.812.48-.367.79-.473 1.08-.473v-1.5c-.75 0-1.376.312-1.99.78-.596.455-1.264 1.125-2.084 1.945l1.06 1.06zm2.362 10.749L7.216 9.698l-1.06 1.061 7.085 7.085 1.06-1.06z" />
              <ToolButton label="Undo" disabled={!canUndo} onClick={undo}
                d="M9 15L3 9m0 0l6-6M3 9h12a6 6 0 010 12h-3" />
              <ToolButton label="Clear" onClick={clearCanvas}
                d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0" />
            </div>
            <div className="flex items-center gap-2">
              <ToolButton label="Save" onClick={saveDrawing}
                d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3" />
              <ToolButton label="Gallery" onClick={() => setShowGallery(true)}
                d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909m-18 3.75h16.5a1.5 1.5 0 001.5-1.5V6a1.5 1.5 0 00-1.5-1.5H3.75A1.5 1.5 0 002.25 6v12a1.5 1.5 0 001.5 1.5zm10.5-11.25h.008v.008h-.008V8.25zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0z" />
              <ToolButton label="Hide" onClick={() => setShowTools(false)}
                d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
            </div>
          </div>

          <div className="flex items-center gap-3 mb-2">
            <span className="text-paint-textMuted text-xs w-14">Size</span>
            <input type="range" min="1" max="60" value={brushSize}
              onChange={(e) => setBrushSize(Number(e.target.value))}
              className="flex-1 accent-paint-primary" aria-label="Brush size" />
            <span className="text-paint-textMuted text-xs w-10 text-right">{brushSize}px</span>
          </div>
          <div className="flex items-center gap-3 mb-3">
            <span className="text-paint-textMuted text-xs w-14">Opacity</span>
            <input type="range" min="0.1" max="1" step="0.05" value={opacity}
              onChange={(e) => setOpacity(Number(e.target.value))}
              className="flex-1 accent-paint-primary" aria-label="Brush opacity" disabled={tool === 'eraser'} />
            <span className="text-paint-textMuted text-xs w-10 text-right">{Math.round(opacity * 100)}%</span>
          </div>

          <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-hide">
            <label className="relative flex-shrink-0 w-8 h-8 rounded-full border-2 border-paint-border overflow-hidden cursor-pointer"
              style={{ background: 'conic-gradient(red, yellow, lime, cyan, blue, magenta, red)' }} title="Custom color">
              <input type="color" value={brushColor}
                onChange={(e) => { setBrushColor(e.target.value); setTool('brush') }}
                className="absolute inset-0 opacity-0 cursor-pointer" aria-label="Custom color" />
            </label>
            {COLORS.map((color) => (
              <button key={color}
                className={`color-swatch flex-shrink-0 ${brushColor === color && tool === 'brush' ? 'active' : ''}`}
                style={{ backgroundColor: color, borderColor: color === '#ffffff' ? '#2a2a4a' : undefined }}
                onClick={() => { setBrushColor(color); setTool('brush') }}
                aria-label={`Color ${color}`} aria-pressed={brushColor === color} />
            ))}
          </div>
        </div>
      </div>

      {toast && (
        <div className="fixed top-6 left-1/2 -translate-x-1/2 z-30 bg-paint-surface text-paint-text px-4 py-2 rounded-lg shadow-lg animate-slide-down text-sm">
          {toast}
        </div>
      )}

      {/* Gallery */}
      {showGallery && (
        <div className="fixed inset-0 z-20 bg-paint-bg/95 backdrop-blur-sm flex flex-col animate-fade-in">
          <div className="flex items-center justify-between p-4 border-b border-paint-border">
            <h2 className="text-lg font-semibold text-paint-text">Gallery</h2>
            <button onClick={() => setShowGallery(false)} className="p-2 rounded-lg text-paint-text hover:bg-paint-surface" aria-label="Close gallery">
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>
          {drawings.length === 0 ? (
            <div className="flex-1 flex items-center justify-center text-paint-textMuted">No drawings yet. Tap Save to keep one here.</div>
          ) : (
            <div className="flex-1 overflow-y-auto p-4 grid grid-cols-2 sm:grid-cols-3 gap-3 content-start">
              {drawings.map((d, i) => (
                <div key={d.id} className="relative group">
                  <button onClick={() => openDrawing(d)} className="block w-full">
                    <img src={d.imageData} alt={`Drawing ${i + 1}`}
                      className="w-full aspect-square object-cover rounded-lg border border-paint-border bg-white" />
                  </button>
                  <button
                    onClick={() => deleteDrawing(d.id)}
                    className="absolute top-2 right-2 p-1.5 bg-paint-bg/80 rounded-full text-paint-text hover:bg-paint-secondary"
                    aria-label="Delete drawing"
                  >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                  </button>
                  <p className="text-[11px] text-paint-textDim mt-1">{new Date(d.createdAt).toLocaleString()}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function ToolButton({ label, d, active, disabled, onClick }) {
  return (
    <button className={`tool-btn ${active ? 'active' : ''}`} onClick={onClick} disabled={disabled} aria-label={label} aria-pressed={active}>
      <svg className="w-5 h-5 mb-0.5" fill="none" stroke="currentColor" strokeWidth={1.6} viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" d={d} />
      </svg>
      <span>{label}</span>
    </button>
  )
}
