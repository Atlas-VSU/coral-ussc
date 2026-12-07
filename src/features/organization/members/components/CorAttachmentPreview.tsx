"use client";

import { ExternalLink, FileText, ImageIcon } from "lucide-react";

interface CorAttachmentPreviewProps {
  corSignedUrl: string | null;
  corContentType: string;
}

export function CorAttachmentPreview({
  corSignedUrl,
  corContentType,
}: CorAttachmentPreviewProps) {
  const isPdf =
    corContentType.toLowerCase().includes("pdf") ||
    Boolean(corSignedUrl?.toLowerCase().includes(".pdf"));

  return (
    <div className="rounded-md border !border-[#2E7D32]/20 bg-[#8BC34A]/5 p-3">
      <span className="flex items-center gap-2 text-sm font-semibold text-[#1B5E20] mb-2">
        <FileText className="h-4 w-4" />
        Certificate of Registration (COR)
      </span>

      {corSignedUrl ? (
        isPdf ? (
          <a
            href={corSignedUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-md bg-[#8BC34A]/15 px-3 py-1.5 text-xs font-semibold text-[#1B5E20] hover:bg-[#8BC34A]/30 transition-colors"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            View COR PDF
          </a>
        ) : (
          <div className="space-y-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={corSignedUrl}
              alt="Certificate of Registration"
              className="max-h-56 w-full rounded-md border border-[#2E7D32]/20 object-contain bg-white"
            />
            <a
              href={corSignedUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs text-[#2E7D32] hover:underline"
            >
              <ImageIcon className="h-3.5 w-3.5" />
              Open full image
            </a>
          </div>
        )
      ) : (
        <p className="text-xs text-muted-foreground">
          COR preview is temporarily unavailable. Try refreshing the list.
        </p>
      )}
    </div>
  );
}
