interface PageHeaderProps {
  title: string
  subtitle?: string
  actions?: React.ReactNode
}

export default function PageHeader({ title, subtitle, actions }: PageHeaderProps) {
  return (
    <div className="flex items-start justify-between flex-wrap gap-3 mb-6">
      <div>
        {/* The "Retail Ops" eyebrow that used to sit here is GONE.
            It was kcp-portal's name for this app, printed above every page
            title — so it was both stale and a second copy of something the
            lockup already says, correctly, in the top left. Renaming it to
            "Store Ops" would have fixed the word and kept the repetition. */}
        <h1 className="text-xl font-semibold text-ink">{title}</h1>
        {subtitle && <p className="text-sm text-muted mt-0.5">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2 flex-wrap">{actions}</div>}
    </div>
  )
}
