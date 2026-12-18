import { API_URL } from './api'

/** Where the browser fetches a clip's thumbnail for a camera. `v` (the In) makes a moved In a new address; `r` is the row's retry count. The API answers 404 when it has none. */
export const thumbUrl = (clipId: string, streamId: string, inT: string, retry = 0) =>
  `${API_URL}/api/v1/clips/${encodeURIComponent(clipId)}/thumbnail?streamId=${encodeURIComponent(streamId)}&v=${inT}${retry > 0 ? `&r=${retry}` : ''}`
