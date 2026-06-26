// Signed URL minting. Default: a self-contained HMAC scheme (works for a custom
// CDN edge and is dependency-free). For AWS S3, swap in a SigV4 presigner that
// satisfies the same SignedUrlSigner port — see createS3Signer note below.
import { createHmac } from 'node:crypto';
import type { SignedUrlSigner } from '../vault/asset-service';

export interface HmacSignerConfig {
  baseUrl: string; // e.g. https://cdn.shop.example
  secret: string; // edge-shared signing secret
  nowMs?: () => number;
}

/**
 * Produces URLs like:
 *   {baseUrl}/{storageKey}?exp={unix}&sig={hmac}
 * The edge recomputes HMAC(`${storageKey}.${exp}`) and checks exp — so the
 * raw storage key is opaque to the client and the link self-expires (P3).
 */
export function createHmacUrlSigner(config: HmacSignerConfig): SignedUrlSigner {
  const now = config.nowMs ?? (() => Date.now());
  return {
    async sign({ storageKey, expiresInSec }) {
      const exp = Math.floor(now() / 1000) + Math.max(1, expiresInSec);
      const sig = createHmac('sha256', config.secret).update(`${storageKey}.${exp}`).digest('hex');
      const path = storageKey.split('/').map(encodeURIComponent).join('/');
      return `${config.baseUrl}/${path}?exp=${exp}&sig=${sig}`;
    },
  };
}

// Production S3 alternative (requires @aws-sdk/client-s3 + s3-request-presigner):
//
//   import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
//   import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
//   export function createS3Signer(s3: S3Client): SignedUrlSigner {
//     return {
//       async sign({ storageKey, bucket, expiresInSec }) {
//         return getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: storageKey }),
//           { expiresIn: expiresInSec });
//       },
//     };
//   }
