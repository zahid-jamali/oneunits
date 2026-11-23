import { createContext, useContext, useState, useCallback, useEffect, useMemo } from 'react'
import { saveDrawing, getDrawings, deleteDrawing } from '../services/db'

const PaintContext = createContext(null)

// Holds paint tool settings + saved drawings so they survive navigation.
export function PaintProvider({ children }) {
  const [tool, setTool] = useState('brush') // brush | eraser
  const [brushSize, setBrushSize] = useState(6)
  const [brushColor, setBrushColor] = useState('#000000')
  const [opacity, setOpacity] = useState(1)
  const [drawings, setDrawings] = useState([])

  const reload = useCallback(async () => {
    try {
      const saved = await getDrawings()
      setDrawings([...saved].reverse())
    } catch (e) {
      console.error('Failed to load drawings', e)
    }
  }, [])

  useEffect(() => { reload() }, [reload])

  const addDrawing = useCallback(async (imageData) => {
    await saveDrawing(imageData)
    await reload()
  }, [reload])

  const removeDrawing = useCallback(async (id) => {
    await deleteDrawing(id)
    await reload()
  }, [reload])

  const value = useMemo(() => ({
    tool, setTool,
    brushSize, setBrushSize,
    brushColor, setBrushColor,
    opacity, setOpacity,
    drawings,
    addDrawing,
    deleteDrawing: removeDrawing,
  }), [tool, brushSize, brushColor, opacity, drawings, addDrawing, removeDrawing])

  return <PaintContext.Provider value={value}>{children}</PaintContext.Provider>
}

export function usePaint() {
  const context = useContext(PaintContext)
  if (!context) throw new Error('usePaint must be used within PaintProvider')
  return context
}
