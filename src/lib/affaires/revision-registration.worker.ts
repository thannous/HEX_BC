import { suggestRevisionRegistration } from './revision-registration-fit';
import type { RevisionImage } from './revision-registration';

self.onmessage = ({ data }: MessageEvent<{ older: RevisionImage; newer: RevisionImage }>) => {
  self.postMessage(suggestRevisionRegistration(data.older, data.newer));
};
