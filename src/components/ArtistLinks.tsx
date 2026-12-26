import { Fragment, type ReactNode } from "react";
import { useTrackActions } from "../context/TrackActionsContext";

interface ArtistEntry {
  id?: number | string | null;
  name: string;
}

interface ArtistLinksProps {
  artists?: readonly ArtistEntry[] | null;
  fallback?: string;
  renderName?: (name: string) => ReactNode;
  onArtistClick?: (artistId: number) => void;
}

export function validArtistId(value: ArtistEntry["id"]): number | null {
  if (typeof value === "string" && !/^[0-9]+$/.test(value.trim())) {
    return null;
  }

  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export default function ArtistLinks({
  artists,
  fallback = "",
  renderName,
  onArtistClick,
}: ArtistLinksProps) {
  const { openArtist } = useTrackActions();
  const navigate = onArtistClick ?? openArtist;

  if (!artists?.length) return <>{fallback}</>;

  return (
    <>
      {artists.map((artist, index) => {
        const id = validArtistId(artist.id);
        const label = renderName ? renderName(artist.name) : artist.name;

        return (
          <Fragment key={`${artist.id ?? "unknown"}-${index}`}>
            {index > 0 && (
              <span onClick={(event) => event.stopPropagation()}>, </span>
            )}
            {id !== null ? (
              <button
                type="button"
                title={artist.name}
                className="inline cursor-pointer hover:text-[#ffcc00] hover:underline underline-offset-2 transition-colors duration-150 focus-visible:text-[#ffcc00]"
                style={{
                  font: "inherit",
                  letterSpacing: "inherit",
                  verticalAlign: "baseline",
                }}
                onClick={(event) => {
                  event.stopPropagation();
                  navigate(id);
                }}
              >
                {label}
              </button>
            ) : (
              <span
                className="cursor-default"
                onClick={(event) => event.stopPropagation()}
              >
                {label}
              </span>
            )}
          </Fragment>
        );
      })}
    </>
  );
}
