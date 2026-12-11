import { suggestRevisionTranslation, type RevisionImage } from './revision-registration';

self.onmessage = ({ data }: MessageEvent<{ older: RevisionImage; newer: RevisionImage }>) => {
  self.postMessage(suggestRevisionTranslation(data.older, data.newer));
};
