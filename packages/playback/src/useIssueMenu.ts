import { useEffect, useRef, useState } from 'react'
import type { Client } from './index.ts'
import type { LibraryState } from './useLibrary.ts'
import { canReport, DiscoverError, issueLabels, type IssueProblem, type IssueTarget, type Link } from './seerr.ts'

type Quick = NonNullable<LibraryState['quick']>
type Report =
  | { step: 'loading' | 'sending' | 'sent' }
  | { step: 'error'; message: string }
  | { step: 'choose'; target: IssueTarget }
  | { step: 'confirm'; target: IssueTarget; problem: IssueProblem }

export function useIssueMenu(quick: Quick | undefined, api: Client['seerr'] | undefined,
  link: Link | undefined, foreground: boolean): Quick | undefined {
  const [report, setReport] = useState<Report>()
  const pending = useRef<AbortController | undefined>(undefined)
  const item = quick?.item

  useEffect(() => {
    setReport(undefined)
    return () => {
      pending.current?.abort()
      pending.current = undefined
    }
  }, [api, link, item])

  if (!quick || !api || !link || !canReport(link) || quick.warning || quick.cancelLabel !== 'Cancel' ||
    (quick.item.type !== 'Movie' && quick.item.type !== 'Episode')) return quick

  async function run(action: (signal: AbortSignal) => Promise<Report>, sending = false) {
    if (pending.current || !foreground) return
    const controller = new AbortController()
    pending.current = controller
    setReport({ step: sending ? 'sending' : 'loading' })
    try {
      const next = await action(controller.signal)
      if (!controller.signal.aborted) setReport(next)
    } catch (error) {
      if (!controller.signal.aborted) {
        setReport({ step: 'error', message: error instanceof DiscoverError ? error.message
          : 'Could not verify this title. Check the connection to Jellyfin and Seerr.' })
      }
    } finally {
      if (pending.current === controller) pending.current = undefined
    }
  }

  if (!report) {
    const open = () => {
      if (!quick.busy) void run(async signal => ({
        step: 'choose', target: await api.issueTarget(quick.item, signal)
      }))
    }
    return { ...quick, actions: [...quick.actions, { label: 'Report issue', section: 'bottom', run: open }] }
  }

  const panel: Quick = {
    ...quick, compact: false, item: { ...quick.item, name: 'Report issue' }, actions: [], error: '',
    busy: report.step === 'sending',
    close: () => {
      if (report.step === 'sending') return
      if (report.step === 'confirm') return setReport({ step: 'choose', target: report.target })
      pending.current?.abort()
      pending.current = undefined
      setReport(undefined)
      if (report.step === 'sent' || report.step === 'error') quick.close()
    }
  }
  switch (report.step) {
    case 'loading': return { ...panel, hint: 'Finding this title in Seerr…' }
    case 'sending': return { ...panel, hint: 'Sending report…' }
    case 'sent': return { ...panel, hint: 'Report sent to Seerr.', cancelLabel: 'Close' }
    case 'error': return { ...panel, error: report.message, cancelLabel: 'Close' }
    case 'choose': return {
      ...panel, hint: report.target.title,
      actions: (Object.keys(issueLabels) as IssueProblem[]).map(problem => ({
        label: issueLabels[problem], run: () => setReport({ step: 'confirm', target: report.target, problem })
      }))
    }
    case 'confirm': return {
      ...panel, hint: report.target.title, warning: 'Send “' + issueLabels[report.problem] + '” to Seerr?',
      actions: [{ label: 'Send report', run: () => void run(async signal => {
        await api.report(link, report.target, report.problem, signal)
        return { step: 'sent' }
      }, true) }]
    }
  }
}
