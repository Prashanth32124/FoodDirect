"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, Check, RefreshCw, X } from "lucide-react";
import { getCurrentPositionWithFallback } from "@/lib/browser-geo";

export interface CapturedPhotoPayload {
  photo_data_url: string;
  lat: number;
  lng: number;
  accuracy_meters?: number;
  capture_source: "LIVE_CAMERA";
  size_kb: number;
}

/**
 * Compresses a captured video frame to ~150-200 KB JPEG strictly in-memory.
 * No file/gallery input exists anywhere in this component.
 */
function compressVideoFrameToJpeg(video: HTMLVideoElement): {
  dataUrl: string;
  sizeKb: number;
} {
  const maxWidth = 1024;
  const srcW = video.videoWidth || 640;
  const srcH = video.videoHeight || 480;
  const scale = srcW > maxWidth ? maxWidth / srcW : 1;
  const targetW = Math.max(320, Math.round(srcW * scale));
  const targetH = Math.max(240, Math.round(srcH * scale));

  const canvas = document.createElement("canvas");
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Could not initialize camera canvas context.");
  }
  ctx.drawImage(video, 0, 0, targetW, targetH);

  let quality = 0.72;
  let dataUrl = canvas.toDataURL("image/jpeg", quality);
  let approxBytes = Math.round(((dataUrl.length - 23) * 3) / 4);

  while (approxBytes > 210_000 && quality > 0.3) {
    quality -= 0.1;
    dataUrl = canvas.toDataURL("image/jpeg", quality);
    approxBytes = Math.round(((dataUrl.length - 23) * 3) / 4);
  }

  return {
    dataUrl,
    sizeKb: Math.max(1, Math.round(approxBytes / 1024)),
  };
}

export function LiveCameraCapture({
  open,
  title,
  overlayPrompt,
  subPrompt,
  submitting = false,
  geoContext = "driver",
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  overlayPrompt: string;
  subPrompt?: string;
  submitting?: boolean;
  geoContext?: "customer" | "driver";
  onClose: () => void;
  onConfirm: (payload: CapturedPhotoPayload) => Promise<void> | void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);
  const [previewSizeKb, setPreviewSizeKb] = useState<number>(0);
  const [gpsLoading, setGpsLoading] = useState(false);

  const stopStream = useCallback(() => {
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
    }
  }, []);

  const startCamera = useCallback(async () => {
    setCameraError(null);
    stopStream();

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      setCameraError(
        "Live camera is unavailable on this browser. Please allow camera access over HTTPS."
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);
      }
    } catch (err) {
      setCameraError(
        err instanceof Error
          ? err.message
          : "Camera permission denied. Enable live camera access to proceed."
      );
    }
  }, [stopStream]);

  useEffect(() => {
    if (!open) {
      setPreviewDataUrl(null);
      setPreviewSizeKb(0);
      setCameraError(null);
      stopStream();
      return;
    }
    if (!previewDataUrl) {
      void startCamera();
    }
    return () => {
      stopStream();
    };
  }, [open, previewDataUrl, startCamera, stopStream]);

  if (!open) return null;

  function handleSnap() {
    const video = videoRef.current;
    if (!video) return;
    try {
      const { dataUrl, sizeKb } = compressVideoFrameToJpeg(video);
      setPreviewDataUrl(dataUrl);
      setPreviewSizeKb(sizeKb);
      stopStream();
    } catch (err) {
      setCameraError(
        err instanceof Error ? err.message : "Failed to capture frame."
      );
    }
  }

  async function handleConfirmPhoto() {
    if (!previewDataUrl || submitting || gpsLoading) return;
    setGpsLoading(true);
    setCameraError(null);
    try {
      const pos = await getCurrentPositionWithFallback({
        freshOnly: true,
        context: geoContext,
      });
      if (!pos.ok) {
        setCameraError(pos.message);
        setGpsLoading(false);
        return;
      }
      await onConfirm({
        photo_data_url: previewDataUrl,
        lat: pos.lat,
        lng: pos.lng,
        ...(typeof pos.accuracy === "number"
          ? { accuracy_meters: Math.round(pos.accuracy) }
          : {}),
        capture_source: "LIVE_CAMERA",
        size_kb: previewSizeKb,
      });
    } catch (err) {
      setCameraError(
        err instanceof Error ? err.message : "Failed to upload live photo."
      );
    } finally {
      setGpsLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3">
      <div className="flex w-full max-w-md flex-col overflow-hidden rounded-2xl bg-[#111827] text-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
          <div>
            <p className="text-[14px] font-extrabold">{title}</p>
            <p className="text-[11px] text-white/70">
              Live camera only • Gallery uploads disabled
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close camera"
            className="flex size-8 items-center justify-center rounded-full bg-white/10 hover:bg-white/20"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="relative aspect-[3/4] w-full overflow-hidden bg-black">
          {previewDataUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={previewDataUrl}
              alt="Captured verification preview"
              className="h-full w-full object-cover"
            />
          ) : (
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              className="h-full w-full object-cover"
            />
          )}

          {/* Mandatory Verification Prompt Overlay */}
          <div className="pointer-events-none absolute inset-x-3 top-3 rounded-xl border border-[#00A859]/60 bg-black/70 px-3 py-2 text-center backdrop-blur">
            <p className="text-[12px] font-extrabold text-[#4ADE80]">
              {overlayPrompt}
            </p>
            {subPrompt && (
              <p className="mt-0.5 text-[11px] text-white/85">{subPrompt}</p>
            )}
          </div>

          {previewDataUrl && (
            <div className="pointer-events-none absolute bottom-3 left-3 rounded-full bg-black/70 px-2.5 py-1 text-[11px] font-bold text-white/90">
              Compressed: ~{previewSizeKb} KB
            </div>
          )}
        </div>

        {cameraError && (
          <div className="bg-[#D32F2F]/20 px-4 py-2 text-[12px] font-medium text-[#FCA5A5]">
            {cameraError}
          </div>
        )}

        <div className="flex items-center gap-2 p-3">
          {!previewDataUrl ? (
            <button
              type="button"
              onClick={handleSnap}
              className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#00A859] text-[14px] font-extrabold text-white hover:bg-[#008F4C]"
            >
              <Camera className="size-4" />
              <span>Capture Live Photo</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={submitting || gpsLoading}
                onClick={() => setPreviewDataUrl(null)}
                className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-white/20 bg-white/10 text-[13px] font-bold text-white disabled:opacity-50"
              >
                <RefreshCw className="size-4" />
                <span>Retake</span>
              </button>
              <button
                type="button"
                disabled={submitting || gpsLoading}
                onClick={() => void handleConfirmPhoto()}
                className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#00A859] text-[13px] font-extrabold text-white hover:bg-[#008F4C] disabled:opacity-50"
              >
                <Check className="size-4" />
                <span>
                  {gpsLoading
                    ? "Getting GPS..."
                    : submitting
                      ? "Uploading..."
                      : cameraError
                        ? "Retry Upload"
                        : "Use Photo & Upload"}
                </span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
