import { Component } from 'react'

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    console.error('App crashed:', error, info)
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="h-full bg-paint-bg flex flex-col items-center justify-center gap-4 p-6 text-center">
        <p className="text-paint-text text-lg font-semibold">Something went wrong</p>
        <p className="text-paint-textMuted text-sm max-w-sm break-words">{String(this.state.error?.message || this.state.error)}</p>
        <button className="auth-btn-primary max-w-xs" onClick={() => { window.location.href = '/' }}>
          Reload
        </button>
      </div>
    )
  }
}
