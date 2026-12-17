import style from '../styles/Stream.module.css';
import { motion, AnimatePresence } from 'motion/react';
import {
  useContext,
  useState,
  useEffect,
  useRef,
  memo,
  useMemo,
  useCallback
} from 'react';
import { AppContext } from '../App.jsx';
import {
  services,
  ANIVEXA_PROVIDERS,
  normalizeMediaItem
} from '../services/manager/index.js';
import { MyPlayer } from '../components/Video/Video.jsx';
import {
  ArrowLeft,
  ChevronDown,
  Monitor,
  HardDrive,
  Tv,
  Server,
  Headphones,
  Film,
  Volume2,
  MonitorPlay,
  Clapperboard,
  ListOrdered,
  Layers
} from 'lucide-react';

// Case/whitespace-tolerant title normalization for the meta-title gate.
const normTitle = value =>
  (value || '').trim().toLowerCase().replace(/\s+/g, ' ');

const providerOrder = name => {
  const index = ANIVEXA_PROVIDERS.indexOf(name);
  return index === -1 ? Number.MAX_SAFE_INTEGER : index;
};

const IMAGE_CHECK_TIMEOUT = 10000;

// Real load test: an <img> only knows a URL is broken when it fires `error`.
const canLoadImage = src =>
  new Promise(resolve => {
    if (typeof src !== 'string' || !src.trim()) {
      resolve(false);
      return;
    }

    const image = new Image();
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish(false);
      image.src = '';
    }, IMAGE_CHECK_TIMEOUT);

    image.onload = () => finish(true);
    image.onerror = () => finish(false);
    image.decoding = 'async';
    image.src = src.trim();
  });

// Episode artwork is preferred, but only when it actually loads; otherwise
// fall back to the anime banner, then its cover.
const pickThumbnail = async candidates => {
  const seen = new Set();

  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;

    const src = candidate.trim();
    if (!src || seen.has(src)) continue;

    seen.add(src);
    if (await canLoadImage(src)) return src;
  }

  return null;
};

function EpisodeThumbnail({ src, number }) {
  const [failedSrc, setFailedSrc] = useState(null);

  if (!src || failedSrc === src) {
    return <div className={style.noImage}>{number}</div>;
  }

  return (
    <img
      src={src}
      loading='lazy'
      decoding='async'
      onError={() => setFailedSrc(src)}
    />
  );
}

// Dropdown "providers": providers with â‰¥1 non-empty audio list whose
// meta.title equals this anime (english or romaji, normalized) â€”
// wrong-series matches never appear. Kept as a pure helper so the list is
// derived on every render from App's live provider state.
function getVerifiedProviders(providers, titles) {
  const normalizedTitles = new Set(
    (titles || []).map(normTitle).filter(Boolean)
  );
  if (!normalizedTitles.size) return [];

  return Object.keys(providers || {})
    .filter(name => {
      const provider = providers[name];
      const hasEpisodes = Object.values(provider?.episodes || {}).some(
        list => Array.isArray(list) && list.length
      );
      return (
        hasEpisodes && normalizedTitles.has(normTitle(provider?.meta?.title))
      );
    })
    .sort((a, b) => providerOrder(a) - providerOrder(b));
}

// Icon per provider (lucide-react). Falls back to `Monitor` for anything
// not explicitly mapped, so every provider row always shows an icon.
const PROVIDER_ICONS = {
  default: Monitor,
  '9anime': Tv,
  anix: Tv,
  animepahe: Monitor,
  animekisa: Monitor,
  gogoanime: Tv,
  zoro: Tv,
  animeflix: Tv,
  animeheaven: Tv,
  yugen: HardDrive
};

// Longest audio list length for a provider = how many episodes are available.
const providerEpCount = (allProviders, name) => {
  const provider = allProviders?.[name];
  if (!provider) return 0;
  const lists = Object.values(provider?.episodes || {}).filter(list =>
    Array.isArray(list)
  );
  return lists.reduce((max, list) => Math.max(max, list.length), 0);
};

// ---- Related anime ---------------------------------------------------------
// AniList relation edges arrive as { relationType, node }. Both related
// sections are ordered chronologically by each title's startDate; titles with
// no date at all sort last.
const startDateKey = node => {
  const year = node?.startDate?.year ?? node?.seasonYear;
  if (!year) return Number.MAX_SAFE_INTEGER;
  return (
    year * 10000 +
    (node?.startDate?.month ?? 0) * 100 +
    (node?.startDate?.day ?? 0)
  );
};

const sortByStartDate = entries =>
  [...entries].sort((a, b) => startDateKey(a.node) - startDateKey(b.node));

const formatRelationType = type =>
  (type || '')
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, char => char.toUpperCase());

const formatRelationTypes = types =>
  (types || []).map(formatRelationType).join(' / ') || 'Related';

// Split relations into:
//   continued — PREQUEL/SEQUEL edges in chronological order (watch order)
//   related   — every other relation in chronological order (NO MANGA:
//               ANIME-type nodes only, which also drops novels etc.)
// The current title and duplicate nodes are collapsed into one entry.
const buildRelationSections = (edges, currentId) => {
  const byId = new Map();

  for (const edge of edges || []) {
    const node = edge?.node;
    if (!node?.id) continue;
    if (currentId != null && String(node.id) === String(currentId)) continue;
    if (node.type !== 'ANIME') continue;

    const existing = byId.get(node.id);
    if (existing) {
      if (edge.relationType) existing.types.add(edge.relationType);
    } else {
      byId.set(node.id, {
        node,
        types: new Set(edge.relationType ? [edge.relationType] : [])
      });
    }
  }

  const continued = [];
  const related = [];

  for (const entry of byId.values()) {
    if (entry.types.has('PREQUEL') || entry.types.has('SEQUEL')) {
      continued.push(entry);
    } else {
      related.push(entry);
    }
  }

  return {
    continued: sortByStartDate(continued),
    related: sortByStartDate(related)
  };
};

function RelatedAnimeCard({ entry, variant, onSelect }) {
  const { node } = entry;
  const title = node.title?.english || node.title?.romaji || 'Untitled';
  const isContinued = variant === 'continued';
  const classes = isContinued
    ? {
        item: style.orderedItem,
        image: style.orderedImage,
        info: style.orderedInfo,
        title: style.orderedTitle,
        type: style.orderedType
      }
    : {
        item: style.relatedItem,
        image: style.relatedImage,
        info: style.relatedInfo,
        title: style.relatedTitle,
        type: style.relatedType
      };
  const relationTypes = isContinued
    ? [...entry.types].filter(t => t === 'PREQUEL' || t === 'SEQUEL')
    : [...entry.types];

  return (
    <div className={classes.item} onClick={() => onSelect(node)}>
      {node.coverImage?.large ? (
        <img
          className={classes.image}
          src={node.coverImage.large}
          alt={title}
          loading='lazy'
          decoding='async'
        />
      ) : (
        <div className={classes.image} />
      )}
      <div className={classes.info}>
        <div className={classes.title}>{title}</div>
        <div className={classes.type}>
          {formatRelationTypes(relationTypes)}
        </div>
      </div>
    </div>
  );
}

function Stream({
  providers,
  providersLoading,
  anime,
  selProvider,
  selAudio,
  selVideoType
}) {
  const {
    setNavigatorOpen,
    setSelProvider,
    setSelAudio,
    setSelVideoType,
    setViewAnimeData,
    setPage,
    navigate,
    handleBack
  } = useContext(AppContext);

  const animeId = anime?.id;

  const [descExpanded, setDescExpanded] = useState(false);
  const [isLongSypnosis, setIsLongSypnosis] = useState(false);
  const [thumbnail, setThumbnail] = useState(null);
  const [episode, setEpisode] = useState(0);
  const [openDropdown, setOpenDropDown] = useState(null);
  const [hideNavTop, setHideNavTop] = useState(false);
  const [availDropdown, setAvailDropdown] = useState({
    audios: [],
    videoTypes: []
  });
  const [videoSource, setVideoSource] = useState({
    src: null,
    type: null,
    kind: null,
    provider: null,
    audio: null,
    error: null
  });
  const [relatedState, setRelatedState] = useState({
    forId: null,
    status: 'loading',
    edges: []
  });

  const animeTitleRef = useRef(null);
  const countDownRef = useRef(null);
  const getEpisodeDataId = useRef(0);
  const thumbnailRequestId = useRef(0);
  const sypnosisRef = useRef(null);
  const containerRef = useRef(null);
  const lastScrollRef = useRef(0);
  const titleAnimationRef = useRef(null);

  const setDropdownState = dr => {
    if (openDropdown === dr) setOpenDropDown(null);
    else setOpenDropDown(dr);
  };

  const prevEpisodeData = useRef(null);

  // Live dropdown list: App merges provider waves into `providers` while
  // this page is mounted, so deriving from the prop keeps the list fresh
  // without a remount or a re-click.
  const availProviders = useMemo(
    () =>
      getVerifiedProviders(providers, [
        anime?.title?.english,
        anime?.title?.romaji
      ]),
    [providers, anime?.title?.english, anime?.title?.romaji]
  );

  // Displayed episode list = the SELECTED provider's longest audio list
  // (sub/dub can differ; the list changes only when the provider changes â€”
  // no global max across providers).
  const selectedProviderEpisodes = useMemo(() => {
    const lists = Object.values(
      providers?.[videoSource.provider]?.episodes || {}
    ).filter(list => Array.isArray(list));
    return lists.reduce((a, b) => (b.length > a.length ? b : a), []);
  }, [providers, videoSource.provider]);

  // Related anime state is keyed by id: until the fetch for THIS anime
  // settles the page shows the loading state, never a previous title's list.
  const relationMatchesAnime = relatedState.forId === animeId;
  const relationStatus = relationMatchesAnime ? relatedState.status : 'loading';

  const relationSections = useMemo(
    () =>
      buildRelationSections(
        relationMatchesAnime ? relatedState.edges : [],
        animeId
      ),
    [relationMatchesAnime, relatedState.edges, animeId]
  );
  const { continued: continuedRelations, related: relatedRelations } =
    relationSections;

  const openRelatedAnime = node => {
    if (!node?.id) return;

    const cover = node.coverImage?.large || '';
    // Relation nodes carry only a subset of the card fields; normalizing
    // fills ViewAnime's required defaults, and ViewAnime overlays the full
    // detail once its own getInfo call resolves.
    const media = normalizeMediaItem({
      ...node,
      status: node.status || 'UNKNOWN',
      coverImage: {
        large: cover,
        extraLarge: cover,
        color: ''
      }
    });

    setViewAnimeData(media);
    setPage('anime');
  };

  const getEpisodeData = async (PROVIDER, AUDIO, TYPE, EPISODE = 0) => {
    const providerList = availProviders;

    // The selected provider is honored when valid; otherwise fall back to
    // the first verified provider (initial mount / provider gated out).
    const provider = providerList.includes(PROVIDER)
      ? PROVIDER
      : providerList[0];

    if (!provider) {
      prevEpisodeData.current = null;
      setAvailDropdown(prev => ({ ...prev, audios: [], videoTypes: [] }));
      thumbnailRequestId.current += 1;
      setThumbnail(null);
      setVideoSource(prev => ({
        ...prev,
        src: null,
        kind: null,
        provider: null,
        audio: null,
        error:
          !providerList.length && Object.keys(providers || {}).length
            ? 'No verified providers for this title'
            : 'No providers with episodes available'
      }));
      return;
    }

    // Audio within the selected provider: requested if it holds the
    // episode, else any audio that does, else the first non-empty list.
    const audioEntries = Object.entries(
      providers[provider]?.episodes || {}
    ).filter(([, list]) => Array.isArray(list) && list.length);

    // Episode slots come only from the SELECTED provider: clamp the
    // requested index to its longest list (switching from a 10-episode
    // provider to a 9-episode one lands on its last episode).
    const providerMax = audioEntries.reduce(
      (max, [, list]) => Math.max(max, list.length),
      0
    );
    EPISODE = Math.max(0, Math.min(EPISODE, providerMax - 1));

    const audiosWithEp = audioEntries
      .filter(([, list]) => list[EPISODE])
      .map(([a]) => a);
    const audio = audiosWithEp.includes(AUDIO)
      ? AUDIO
      : audiosWithEp[0] || audioEntries[0][0];

    // Dedupe on the resolved tuple; failure paths clear the ref so
    // re-clicking retries.
    const prevData = prevEpisodeData.current;
    const newData = [provider, audio, TYPE, EPISODE];
    if (prevData && prevData.every((data, i) => data === newData[i])) return;
    prevEpisodeData.current = newData;

    // Only reset the dropdown lists on a genuine reload â€” doing this before
    // the dedupe guard above emptied the audio/video-type lists whenever the
    // current selection was re-tapped, leaving the dropdowns blank.
    setAvailDropdown(prev => ({ ...prev, audios: [], videoTypes: [] }));
    setEpisode(EPISODE);

    const episodes = providers[provider]?.episodes?.[audio] || [];
    setAvailDropdown(prev => ({ ...prev, audios: audiosWithEp }));

    // Validate candidates before showing them: a 404 must fall through to
    // the banner/cover instead of becoming a broken poster/background.
    const thumbnailId = ++thumbnailRequestId.current;
    setThumbnail(null);
    pickThumbnail([
      episodes[EPISODE]?.image,
      anime?.bannerImage,
      anime?.coverImage?.extraLarge
    ]).then(src => {
      if (thumbnailId === thumbnailRequestId.current) setThumbnail(src);
    });

    setVideoSource(prev => ({
      ...prev,
      src: null,
      kind: null,
      provider,
      audio,
      error: null
    }));

    setSelProvider(provider);
    setSelAudio(audio);

    const id = ++getEpisodeDataId.current;

    const episodeObj = episodes[EPISODE];

    if (!episodeObj?.id) {
      prevEpisodeData.current = null;
      setVideoSource(prev => ({
        ...prev,
        src: null,
        error: `Episode ${
          EPISODE + 1
        } unavailable on ${provider} â€” try another provider`
      }));
      return;
    }

    try {
      // Episode ids are preserved exactly as Anivexa returned them:
      // watch/{provider}/{anilistId}/{audio}/{provider}-{ep}
      const streams = await services.anivexa.getWatchSources(
        episodeObj,
        provider
      );

      if (id !== getEpisodeDataId.current) return;

      if (!Array.isArray(streams) || streams.length === 0) {
        prevEpisodeData.current = null;
        setVideoSource(prev => ({
          ...prev,
          src: null,
          error: `No streams found for ${provider} â€” try another provider`
        }));
        return;
      }

      // Prefer streams the player can render (hls/mp4/embed); DASH entries
      // are filtered out unless nothing else is available.
      const playableStreams = streams.filter(s => s.playable !== false);
      const pool = playableStreams.length > 0 ? playableStreams : streams;

      const result = pool.reduce((acc, stream) => {
        const key = `${stream.server ? stream.server : ''} ${stream.type}`;
        if (!acc[key]) acc[key] = stream;
        return acc;
      }, {});

      const arrList = Object.keys(result);

      setAvailDropdown(prev => ({ ...prev, videoTypes: arrList }));

      // Match by trailing type token ("Streamsb hls" â†’ "hls"); plain string
      // compare â€” no regex (server names may contain metacharacters).
      const tokenOf = v => (v || '').split(' ').at(-1);
      const typeToken = tokenOf(TYPE);
      const prevToken = tokenOf(selVideoType);
      const selectedItem =
        (typeToken && arrList.find(item => tokenOf(item) === typeToken)) ||
        (prevToken && arrList.find(item => tokenOf(item) === prevToken)) ||
        arrList[0];

      const streamResult = result[selectedItem];
      const playable = streamResult.playable !== false;

      // Playable streams go through stream-proxy /stream/proxy; the rare
      // non-playable (DASH) case falls back to stream-proxy's /v1/embed page.
      const src = playable
        ? services.playback.buildProxyUrl(streamResult)
        : services.playback.buildEmbedUrl(streamResult);
      const kind = playable
        ? streamResult.kind && streamResult.kind !== 'unknown'
          ? streamResult.kind
          : streamResult.type?.split(' ')?.at(-1)
        : 'embed';
      const displayType = playable
        ? selectedItem
        : `${streamResult.server || provider} embed`;

      setVideoSource(prev => ({
        ...prev,
        src,
        type: displayType,
        kind,
        error: null
      }));
      setSelVideoType(displayType);
    } catch (e) {
      prevEpisodeData.current = null;
      const cls = e?.errorClass || e?.class || 'network';
      setVideoSource(prev => ({
        ...prev,
        src: null,
        error: `Failed to load streams (${provider}): ${cls} â€” try another provider`
      }));
    }
  };

  const animeTitleDisplay = () => {
    const animeTitle = animeTitleRef.current;
    if (!animeTitle) return;

    const wrapper = animeTitle.children[0];

    const observer = new ResizeObserver(() => {
      titleAnimationRef.current?.cancel();
      titleAnimationRef.current = null;

      if (wrapper.children.length > 1) {
        while (wrapper.children.length > 1) {
          wrapper.removeChild(wrapper.lastChild);
        }
      }

      wrapper.style.transform = 'none';

      const originalTextNode = wrapper.children[0];
      if (!originalTextNode) return;

      const isOverlapping =
        animeTitle.clientWidth < originalTextNode.offsetWidth;

      if (isOverlapping) {
        const textClone = originalTextNode.cloneNode(true);
        wrapper.appendChild(textClone);

        titleAnimationRef.current = wrapper.animate(
          [
            { transform: 'translateX(0)', offset: 0.2 },
            { transform: `translateX(-${originalTextNode.offsetWidth + 50}px)` }
          ],
          {
            duration: 10000,
            easing: 'linear',
            iterations: Infinity
          }
        );
      }
    });

    observer.observe(animeTitle);

    return observer;
  };

  const renderedEpisode = useMemo(
    () =>
      selectedProviderEpisodes.map((episode, idx) => {
        return (
          <div
            key={`ep-${idx}-${episode.title ?? ''}`}
            className={style.episodeItem}
            onClick={() => {
              const { provider, audio, type } = videoSource;
              getEpisodeData(provider, audio, type, idx);
            }}
          >
            <EpisodeThumbnail src={episode.image} number={episode.number} />

            <div className={style.wrapper}>
              <div className={style.episodeTitle}>
                {episode.number && `${episode.number}. `}
                {episode.title}
              </div>
              {episode.description &&
                <div className={style.description}>{episode.description}</div>
              }
            </div>
          </div>
        );
      }),
    [selectedProviderEpisodes, videoSource]
  );

  const sypnosisRefCallback = useCallback(node => {
    sypnosisRef.current = node;

    const observer = new ResizeObserver(() => {
      if (node.scrollHeight > 57.6) {
        setIsLongSypnosis(true);
      } else {
        setIsLongSypnosis(false);
      }
    });
    observer.observe(node);

    return () => {
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    const sypnosisElement = sypnosisRef.current;
    if (!sypnosisElement) return;

    let timeoutId;

    if (descExpanded) {
      sypnosisElement.classList.add(style.expanded);
    } else {
      clearTimeout(timeoutId);
      sypnosisElement.style.height = '57.6px';
      timeoutId = setTimeout(() => {
        sypnosisElement.classList.remove(style.expanded);
      }, 500);
    }
    return () => {
      clearTimeout(timeoutId);
      timeoutId = null;
    };
  }, [descExpanded]);

  useEffect(() => {
    setNavigatorOpen(false);
    navigate('stream', 'preview');

    let PROVIDER = selProvider;
    let AUDIO = selAudio;

    // Mount-time player seeding is intentionally effect-driven.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    getEpisodeData(PROVIDER, AUDIO, selVideoType);

    const titleObserver = animeTitleDisplay();

    const nextAiring = anime.nextAiringEpisode;
    let countdownInterval = null;
    if (nextAiring) {
      const airingAt = nextAiring.airingAt;

      countdownInterval = setInterval(() => {
        const now = Date.now() / 1000;

        const remaining = new Date(Math.max(0, (airingAt - now) * 1000));

        const date = remaining.getUTCDate() - 1;
        const hours = remaining.getUTCHours();
        const minutes = remaining.getUTCMinutes();
        const seconds = remaining.getUTCSeconds();

        const time = [
          date && `${date}d`,
          hours && `${hours}h`,
          minutes && `${minutes}m`,
          `${seconds}s`
        ]
          .filter(Boolean)
          .join(' ');

        if (countDownRef.current)
          countDownRef.current.innerText = `Episode ${nextAiring.episode} in ${time}`;
      }, 1000);
    }

    const containerEl = containerRef.current;

    const handleScroll = e => {
      const target = e.target;

      if (target.scrollTop > lastScrollRef.current && target.scrollTop > 50) {
        setHideNavTop(true);
      } else {
        setHideNavTop(false);
      }

      lastScrollRef.current = target.scrollTop;
    };

    if (containerEl) {
      containerEl.addEventListener('scroll', handleScroll, { passive: true });
    }

    return () => {
      if (titleObserver) {
        titleObserver.disconnect();
      }

      if (titleAnimationRef.current) {
        titleAnimationRef.current.cancel();
        titleAnimationRef.current = null;
      }

      containerEl.removeEventListener('scroll', handleScroll);
      setDescExpanded(false);
      setIsLongSypnosis(false);
      setOpenDropDown(null);
      thumbnailRequestId.current += 1;
      setThumbnail(null);
      setAvailDropdown({
        videoTypes: [],
        audios: []
      });
      countDownRef.current = null;
      prevEpisodeData.current = null;
      setVideoSource({
        src: null,
        type: null,
        kind: null,
        provider: null,
        audio: null,
        error: null
      });

      if (countdownInterval) {
        clearInterval(countdownInterval);
        countdownInterval = null;
      }
    };
  }, []);

  useEffect(() => {
    // Providers keep landing while the user is already on this page. If the
    // first wave had no title-verified provider, auto-resolve as soon as a
    // matching one arrives instead of leaving the error screen up.
    if (videoSource.provider || !availProviders.length) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    getEpisodeData(selProvider, selAudio, selVideoType, episode);
  }, [availProviders.length, videoSource.provider]);

  useEffect(() => {
    // Related anime come from AniList's detail relations. getInfo is cached
    // and inflight-deduped, so this reuses ViewAnime's detail request instead
    // of issuing a second one for the same title.
    if (animeId == null) return;

    let cancelled = false;

    services.anilist
      .getInfo(animeId)
      .then(info => {
        if (cancelled) return;
        const edges = Array.isArray(info?.relations?.edges)
          ? info.relations.edges
          : [];
        setRelatedState({ forId: animeId, status: 'ready', edges });
      })
      .catch(() => {
        if (cancelled) return;
        setRelatedState({ forId: animeId, status: 'error', edges: [] });
      });

    return () => {
      cancelled = true;
    };
  }, [animeId]);

  return (
    <div className={style.container} ref={containerRef}>
      <motion.div
        className={style.animeTitle}
        initial={false}
        animate={{ y: hideNavTop ? -100 : 0, opacity: hideNavTop ? 0 : 1 }}
        transition={{ ease: 'easeInOut' }}
      >
        <div className={style.backBtn} onClick={handleBack}>
          <ArrowLeft size={27.5} />
        </div>
        <div className={style.title} ref={animeTitleRef}>
          <div className={style.wrapper}>
            <span>{anime.title.english || anime.title.romaji}</span>
          </div>
        </div>
      </motion.div>
      <div
        className={style.videoWrapper}
        style={
          thumbnail
            ? { backgroundImage: `url(${JSON.stringify(thumbnail)})` }
            : undefined
        }
      >
        {videoSource.error && !videoSource.src ? (
          <div className={style.errorOverlay}>
            <span>
              {providersLoading && !videoSource.provider
                ? 'Loading providers . . .'
                : videoSource.error}
            </span>
          </div>
        ) : (
          <MyPlayer
            videoType={videoSource.kind || videoSource.type?.split(' ')?.at(-1)}
            // src={videoSource.src}
            poster={thumbnail || undefined}
            onError={() => {
              // Player-level failure (HLS retries exhausted / media error):
              // surface it in the wrapper; clearing the dedupe ref lets the
              // user re-select the same stream to retry.
              prevEpisodeData.current = null;
              setVideoSource(prev => ({
                ...prev,
                src: null,
                error: `Playback failed (${
                  prev.type || prev.kind || 'stream'
                }) â€” try another stream`
              }));
            }}
          />
        )}
      </div>

      {(() => {
        const { provider, type, audio } = videoSource;
        if (!provider || !audio) return;

        const data = providers[provider]?.episodes?.[audio]?.[episode];
        if (!data) return;
        return (
          <div className={style.wrapper}>
            <div className={style.episodeTitle}>
              {episode + 1}. {data.title}
            </div>

            {data.description && (
              <div
                className={`${style.sypnosisContainer} ${
                  isLongSypnosis ? style.islong : ''
                }`}
              >
                <div className={style.head}>Sypnosis</div>
                <motion.div
                  className={style.sypnosis}
                  initial={false}
                  onClick={() => setDescExpanded(value => !value)}
                  animate={{
                    height: descExpanded
                      ? 'auto'
                      : isLongSypnosis
                      ? 57.6
                      : 'auto'
                  }}
                  ref={sypnosisRefCallback}
                >
                  {data.description}
                </motion.div>
                <div
                  className={style.moreLess}
                  onClick={() => setDescExpanded(value => !value)}
                >
                  {isLongSypnosis
                    ? descExpanded
                      ? 'Show Less'
                      : 'Read More'
                    : null}
                </div>
              </div>
            )}

            <div className={style.providerWrapper}>
              <div className={style.selectGroup}>
                <div className={style.selectLabel}>
                  <Server size={11} className={style.labelIcon} /> Provider
                </div>
                <motion.div
                  layout
                  className={style.provider}
                  onClick={() => {
                    setDropdownState('provider');
                  }}
                >
                  {provider}
                  <ChevronDown
                    size={12}
                    className={`${style.chevron} ${
                      openDropdown === 'provider' ? style.chevronOpen : ''
                    }`}
                  />
                </motion.div>
              </div>
              <div className={style.selectGroup}>
                <div className={style.selectLabel}>
                  <Headphones size={11} className={style.labelIcon} /> Audio
                </div>
                <motion.div
                  layout
                  className={style.audio}
                  onClick={() => {
                    setDropdownState('audio');
                  }}
                >
                  {audio || '-'}
                  <ChevronDown
                    size={12}
                    className={`${style.chevron} ${
                      openDropdown === 'audio' ? style.chevronOpen : ''
                    }`}
                  />
                </motion.div>
              </div>
              <div className={style.selectGroup}>
                <div className={style.selectLabel}>
                  <Film size={11} className={style.labelIcon} /> Video Type
                </div>
                <motion.div
                  layout
                  className={style.videoType}
                  onClick={() => {
                    setDropdownState('video-type');
                  }}
                >
                  {type?.split(' ')[0] || 'â€•'}
                  <ChevronDown
                    size={12}
                    className={`${style.chevron} ${
                      openDropdown === 'video-type' ? style.chevronOpen : ''
                    }`}
                  />
                </motion.div>
              </div>

              <AnimatePresence mode='wait'>
                <motion.div
                  className={style.dropdownWrapper}
                  key={openDropdown}
                  initial={{ height: 0 }}
                  animate={{ height: 'auto' }}
                  exit={{ height: 0 }}
                >
                  {openDropdown === 'provider' && (
                    <div className={style.providers} key='providers'>
                      {availProviders.map(p => {
                        const Icon =
                          PROVIDER_ICONS[p] || PROVIDER_ICONS.default;
                        const eps = providerEpCount(providers, p);
                        return (
                          <div
                            key={`provider-${p}`}
                            className={`${style.providerItem} ${
                              p === provider ? style.selected : ''
                            }`}
                            aria-current={p === provider ? 'true' : undefined}
                            onClick={() => {
                              setDropdownState('provider');
                              getEpisodeData(p, audio, type, episode);
                            }}
                          >
                            <Icon size={13} className={style.providerIcon} />
                            <span>{p}</span>
                            <span className={style.providerCount}>
                              {eps} eps
                            </span>
                          </div>
                        );
                      })}
                      {providersLoading && (
                        <div className={style.dropdownLoading}>
                          Checking more providers . . .
                        </div>
                      )}
                    </div>
                  )}
                  {openDropdown === 'audio' && (
                    <div className={style.audios}>
                      {availDropdown.audios.map(a => (
                        <div
                          key={`audio-${a}`}
                          className={a === audio ? style.selected : undefined}
                          aria-current={a === audio ? 'true' : undefined}
                          onClick={() => {
                            setDropdownState('audio');
                            getEpisodeData(provider, a, type, episode);
                          }}
                        >
                          <Volume2 size={13} className={style.rowIcon} />
                          <span>{a}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {openDropdown === 'video-type' && (
                    <div className={style.videoTypes}>
                      {availDropdown.videoTypes.map(t => (
                        <div
                          key={`video-type-${t}`}
                          className={t === type ? style.selected : undefined}
                          aria-current={t === type ? 'true' : undefined}
                          onClick={() => {
                            setDropdownState('video-type');
                            getEpisodeData(provider, audio, t, episode);
                          }}
                        >
                          <MonitorPlay size={13} className={style.rowIcon} />
                          <span>{t}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </motion.div>
              </AnimatePresence>
            </div>

            {anime.nextAiringEpisode && (
              <motion.div
                className={style.countDown}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                ref={countDownRef}
              ></motion.div>
            )}

            <div className={style.episodes}>
              {renderedEpisode && (
                <h4 className={style.episodesHeader}><Clapperboard size={13} /> EPISODES</h4>
              )}
              <div className={style.wrapper}>
                {renderedEpisode ?? 'No avail episodes change provider'}
              </div>
            </div>
            
            {relationStatus === 'loading' && (
              <div className={style.loading}>
                Loading related anime . . .
              </div>
            )}
            {relationStatus === 'error' && (
              <div className={style.error}>Failed to load related anime</div>
            )}
            {relationStatus === 'ready' && continuedRelations.length > 0 && (
              <div className={style.continuedRelation}>
                <h4 className={style.relatedHeader}>
                  <ListOrdered size={13} /> WATCH ORDER
                </h4>
                <div className={style.orderedGrid}>
                  {continuedRelations.map(entry => (
                    <RelatedAnimeCard
                      key={`continued-${entry.node.id}`}
                      entry={entry}
                      variant='continued'
                      onSelect={openRelatedAnime}
                    />
                  ))}
                </div>
              </div>
            )}

            {relationStatus === 'ready' && relatedRelations.length > 0 && (
              <div className={style.related}>
                <h4 className={style.relatedHeader}>
                  <Layers size={13} /> RELATED ANIME
                </h4>
                <div className={style.relatedGrid}>
                  {relatedRelations.map(entry => (
                    <RelatedAnimeCard
                      key={`related-${entry.node.id}`}
                      entry={entry}
                      variant='related'
                      onSelect={openRelatedAnime}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
        );
      })()}

      <div className={style.safeBottom} />
    </div>
  );
}

export default memo(Stream);
