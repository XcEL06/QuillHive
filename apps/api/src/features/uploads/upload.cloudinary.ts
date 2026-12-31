import { v2 as cloudinary } from "cloudinary";
import { withTimeout } from "../../lib/resilience";
import { logger } from "../../lib/logger";
import {
  PRIVATE_DELIVERY_TTL_SECONDS,
  type CloudinaryResourceInfo,
  type DeliveryType,
} from "./upload.logic";

export interface CloudinaryConfig {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
}

/**
 * Thin gateway over the Cloudinary SDK so sign/finalise/sweep logic is
 * unit-testable with a fake. Config is applied per call from current env
 * (via resolveStorageConfig), never cached at import time.
 */
export interface CloudinaryGateway {
  signParams(params: Record<string, string | number | boolean>): string;
  getResource(
    publicId: string,
    resourceType: string,
    deliveryType: string,
  ): Promise<CloudinaryResourceInfo | null>;
  /** True when the object is gone (destroyed or never existed). */
  destroy(publicId: string, resourceType: string, deliveryType: string): Promise<boolean>;
  privateDownloadUrl(publicId: string, format: string, resourceType: string): string;
  variantUrl(publicId: string, width: number): string;
}

export function createCloudinaryGateway(config: CloudinaryConfig): CloudinaryGateway {
  const configure = () =>
    cloudinary.config({
      cloud_name: config.cloudName,
      api_key: config.apiKey,
      api_secret: config.apiSecret,
      secure: true,
    });

  return {
    signParams(params) {
      configure();
      return cloudinary.utils.api_sign_request(params, config.apiSecret);
    },

    async getResource(publicId, resourceType, deliveryType) {
      configure();
      try {
        const resource = await withTimeout(
          cloudinary.api.resource(publicId, {
            resource_type: resourceType,
            type: deliveryType,
          }),
          15_000,
          "cloudinary-admin",
        );
        return resource as CloudinaryResourceInfo;
      } catch (err: any) {
        // Admin API 404 = bytes never arrived (or wrong type): the caller
        // decides whether the intent stays retryable.
        if (err?.http_code === 404 || err?.error?.http_code === 404) return null;
        throw err;
      }
    },

    async destroy(publicId, resourceType, deliveryType) {
      configure();
      try {
        const result = await withTimeout(
          cloudinary.uploader.destroy(publicId, {
            resource_type: resourceType as "image" | "video" | "raw",
            type: deliveryType as DeliveryType,
            invalidate: true,
          }),
          15_000,
          "cloudinary-destroy",
        );
        return result?.result === "ok" || result?.result === "not found";
      } catch (err) {
        logger.warn({ err, publicId }, "cloudinary_destroy_failed");
        return false;
      }
    },

    privateDownloadUrl(publicId, format, resourceType) {
      configure();
      // Short-lived signed URL for type=authenticated objects. The API
      // only redirects to it after its own auth/ownership check, so file
      // bytes (and Range requests) are served by Cloudinary, not proxied.
      return cloudinary.utils.private_download_url(publicId, format, {
        resource_type: resourceType as "image" | "video" | "raw",
        type: "authenticated",
        expires_at: Math.floor(Date.now() / 1000) + PRIVATE_DELIVERY_TTL_SECONDS,
      });
    },

    variantUrl(publicId, width) {
      configure();
      return cloudinary.url(publicId, {
        width,
        crop: "scale",
        quality: "auto",
        fetch_format: "auto",
        secure: true,
      });
    },
  };
}
