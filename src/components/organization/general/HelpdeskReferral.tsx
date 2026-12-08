"use client";

import { ExternalLink, LifeBuoy } from "lucide-react";
import { HELPDESK_URL } from "@/constants/links";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

interface HelpdeskReferralProps {
  variant: "sidebar" | "topbar";
  collapsed?: boolean;
  className?: string;
}

export function HelpdeskReferral({
  variant,
  collapsed = false,
  className,
}: HelpdeskReferralProps) {
  if (variant === "sidebar") {
    if (collapsed) {
      return (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              asChild
              className={cn(
                "size-9 text-muted-foreground hover:bg-primary/10 hover:text-primary",
                className,
              )}
            >
              <a
                href={HELPDESK_URL}
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Report a bug at VERIS Helpdesk"
              >
                <LifeBuoy className="size-4" />
              </a>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="right">Report a Bug</TooltipContent>
        </Tooltip>
      );
    }

    return (
      <Button
        variant="ghost"
        size="sm"
        asChild
        className={cn(
          "w-full justify-start gap-2 text-muted-foreground hover:bg-primary/10 hover:text-primary",
          className,
        )}
      >
        <a
          href={HELPDESK_URL}
          target="_blank"
          rel="noopener noreferrer"
          title="Found a bug or need help? Submit a ticket at VERIS Helpdesk"
        >
          <LifeBuoy className="size-4 shrink-0" />
          <span className="flex-1 truncate text-left">Report a Bug</span>
          <ExternalLink className="size-3 shrink-0 opacity-60" />
        </a>
      </Button>
    );
  }

  return (
    <Button
      variant="outline"
      size="sm"
      asChild
      className={cn(
        "xl:hidden h-9 shrink-0 gap-1.5 px-2.5 sm:px-3 text-xs text-muted-foreground hover:text-primary",
        className,
      )}
    >
      <a
        href={HELPDESK_URL}
        target="_blank"
        rel="noopener noreferrer"
        title="Found a bug or need help? Submit a ticket at VERIS Helpdesk"
        aria-label="Report a bug at VERIS Helpdesk"
      >
        <LifeBuoy className="size-4 shrink-0" />
        <span className="hidden sm:inline">Report a Bug</span>
      </a>
    </Button>
  );
}
