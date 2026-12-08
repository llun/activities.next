export interface StatusPreviewParams {
  text: string
  contentWarning?: string
}

export interface ProfilePreviewParams {
  summary?: string
  fields?: Array<{ name: string; value: string }>
}

export interface ProfilePreviewResult {
  summaryHtml: string
  fields: Array<{ name: string; value: string }>
}

export const previewStatusHtml = async (
  params: StatusPreviewParams,
  signal?: AbortSignal
): Promise<string> => {
  const response = await fetch('/api/v1/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'status',
      text: params.text,
      contentWarning: params.contentWarning
    }),
    signal
  })
  if (!response.ok) {
    throw new Error('Failed to render preview')
  }
  const data = (await response.json()) as { html?: unknown }
  return typeof data.html === 'string' ? data.html : ''
}

export const previewProfileHtml = async (
  params: ProfilePreviewParams,
  signal?: AbortSignal
): Promise<ProfilePreviewResult> => {
  const response = await fetch('/api/v1/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'profile',
      summary: params.summary,
      fields: params.fields
    }),
    signal
  })
  if (!response.ok) {
    throw new Error('Failed to render profile preview')
  }
  const data = (await response.json()) as {
    summaryHtml?: unknown
    fields?: unknown
  }
  return {
    summaryHtml: typeof data.summaryHtml === 'string' ? data.summaryHtml : '',
    fields: Array.isArray(data.fields)
      ? (data.fields as Array<{ name: string; value: string }>)
      : []
  }
}
