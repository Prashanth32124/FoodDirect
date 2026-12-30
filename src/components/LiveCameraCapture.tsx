"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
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
  const srcW = video.videoWidth;
  const srcH = video.videoHeight;
  if (!srcW || !srcH || srcW <= 0 || srcH <= 0) {
    throw new Error("Camera feed is still warming up. Wait a moment and try again.");
  }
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
  const titleId = useId();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);
  const [previewSizeKb, setPreviewSizeKb] = useState<number>(0);
  const [gpsLoading, setGpsLoading] = useState(false);

  const uploadLocked = submitting || gpsLoading;

  const stopStream = useCallback(() => {
    setCameraReady(false);
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
    }
  }, []);

  const markVideoReadyIfSized = useCallback((video: HTMLVideoElement | null) => {
    if (video && video.videoWidth > 0 && video.videoHeight > 0) {
      setCameraReady(true);
    }
  }, []);

  const startCamera = useCallback(async () => {
    setCameraError(null);
    setCameraReady(false);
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
        markVideoReadyIfSized(videoRef.current);
      }
    } catch (err) {
      setCameraError(
        err instanceof Error
          ? err.message
          : "Camera permission denied. Enable live camera access to proceed."
      );
    }
  }, [stopStream, markVideoReadyIfSized]);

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

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !uploadLocked) {
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, uploadLocked, onClose]);

  if (!open) return null;

  function handleSnap() {
    const video = videoRef.current;
    if (!video || !cameraReady || video.videoWidth <= 0 || video.videoHeight <= 0) {
      setCameraError("Camera feed is still starting. Wait a second and try again.");
      return;
    }
    try {
      const { dataUrl, sizeKb } = compressVideoFrameToJpeg(video);
      setCameraError(null);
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
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex max-h-[95dvh] w-full max-w-md flex-col overflow-y-auto rounded-2xl bg-[#111827] text-white shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
          <div>
            <p id={titleId} className="text-[14px] font-extrabold">
              {title}
            </p>
            <p className="text-[11px] text-white/70">
              {uploadLocked
                ? "Upload in progress — please keep this window open"
                : "Live camera only • Gallery uploads disabled"}
            </p>
          </div>
          <button
            type="button"
            disabled={uploadLocked}
            onClick={onClose}
            aria-label="Close camera"
            className="flex size-8 items-center justify-center rounded-full bg-white/10 hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40"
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
              onLoadedMetadata={(e) => markVideoReadyIfSized(e.currentTarget)}
              onCanPlay={(e) => markVideoReadyIfSized(e.currentTarget)}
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

          {!previewDataUrl && !cameraReady && !cameraError && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/40">
              <p className="rounded-full bg-black/70 px-3 py-1.5 text-[12px] font-bold text-white/90">
                Starting live camera...
              </p>
            </div>
          )}

          {previewDataUrl && (
            <div className="pointer-events-none absolute bottom-3 left-3 rounded-full bg-black/70 px-2.5 py-1 text-[11px] font-bold text-white/90">
              Compressed: ~{previewSizeKb} KB
            </div>
          )}
        </div>

        {cameraError && (
          <div className="flex flex-wrap items-center justify-between gap-2 bg-[#D32F2F]/20 px-4 py-2 text-[12px] font-medium text-[#FCA5A5]">
            <span className="min-w-0 flex-1">{cameraError}</span>
            {!previewDataUrl && (
              <button
                type="button"
                onClick={() => void startCamera()}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-white/25 bg-white/10 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-white/20"
              >
                <RefreshCw className="size-3" />
                <span>Retry Camera</span>
              </button>
            )}
          </div>
        )}

        <div className="flex items-center gap-2 p-3">
          {!previewDataUrl ? (
            <button
              type="button"
              disabled={!cameraReady || Boolean(cameraError)}
              onClick={handleSnap}
              className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#00A859] text-[14px] font-extrabold text-white hover:bg-[#008F4C] disabled:opacity-50"
            >
              <Camera className="size-4" />
              <span>
                {cameraReady ? "Capture Live Photo" : "Starting camera..."}
              </span>
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={uploadLocked}
                onClick={() => {
                  setCameraReady(false);
                  setCameraError(null);
                  setPreviewDataUrl(null);
                }}
                className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-white/20 bg-white/10 text-[13px] font-bold text-white disabled:opacity-50"
              >
                <RefreshCw className="size-4" />
                <span>Retake</span>
              </button>
              <button
                type="button"
                disabled={uploadLocked}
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
