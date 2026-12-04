const footer = document.getElementById("site-footer");
const footerContent = document.getElementById("footer-content");
const pet = document.getElementById("pet");
const petSprite = document.getElementById("pet-sprite") || pet;
const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

// Off-screen breathing distance so the cat exits one wall completely before entering the opposite wall.
const PORTAL_GAP_PX = 34;

let walkingInterval = null;
let stateTimeout = null;
let clickCount = 0;
let isAngry = false;
let petX = null;

const meows = [
  "/static/resources/meow1.mp3",
  "/static/resources/meow2.mp3",
  "/static/resources/meow3.mp3"
];

function clearPetTimers() {
  if (walkingInterval) {
    clearInterval(walkingInterval);
    walkingInterval = null;
  }
  if (stateTimeout) {
    clearTimeout(stateTimeout);
    stateTimeout = null;
  }
}

function getFooterZones() {
  const footerW = footer ? footer.clientWidth : window.innerWidth;
  const petW = pet ? (pet.getBoundingClientRect().width || 56) : 56;
  const gap = 14;

  if (!footer || !footerContent) {
    return {
      mode: "floor",
      footerW,
      petW,
      barrierLeft: footerW,
      barrierRight: 0,
      textCenter: footerW / 2
    };
  }

  const fRect = footer.getBoundingClientRect();
  const cRect = footerContent.getBoundingClientRect();
  const textLeft = cRect.left - fRect.left;
  const textRight = cRect.right - fRect.left;
  const barrierLeft = Math.floor(textLeft - gap);
  const barrierRight = Math.ceil(textRight + gap);
  const canFitBesideText = barrierLeft >= petW + 18 && (footerW - barrierRight) >= petW + 18;

  footer.classList.toggle("has-bottom-runway", !canFitBesideText);

  return {
    mode: canFitBesideText ? "split" : "floor",
    footerW,
    petW,
    barrierLeft,
    barrierRight,
    textCenter: (textLeft + textRight) / 2
  };
}

function renderPetAt(x) {
  if (!pet) return;
  pet.style.transform = `translate3d(${x}px, 0, 0)`;
}

function clampToSafeZone(x, z) {
  let clamped = Math.max(0, Math.min(z.footerW - z.petW, x));
  if (z.mode === "split") {
    const center = clamped + z.petW / 2;
    if (center >= z.barrierLeft && center <= z.barrierRight) {
      clamped = center < z.textCenter
        ? Math.max(0, z.barrierLeft - z.petW)
        : Math.min(z.footerW - z.petW, z.barrierRight);
    } else if (center < z.barrierLeft && clamped + z.petW > z.barrierLeft) {
      clamped = Math.max(0, z.barrierLeft - z.petW);
    } else if (center > z.barrierRight && clamped < z.barrierRight) {
      clamped = Math.min(z.footerW - z.petW, z.barrierRight);
    }
  }
  return clamped;
}

function initPetPosition() {
  if (!pet) return;
  const z = getFooterZones();
  if (petX === null) {
    petX = z.mode === "split"
      ? Math.max(12, z.barrierLeft - z.petW - 22)
      : Math.max(12, Math.round(z.footerW / 2 - z.petW / 2));
  } else {
    petX = clampToSafeZone(petX, z);
  }
  renderPetAt(petX);
}

function stepPet(delta) {
  if (!pet) return { hitBarrier: true, isVisible: true };
  const z = getFooterZones();
  if (petX === null) initPetPosition();

  let next = petX + delta;
  let hitBarrier = false;

  if (z.mode === "split") {
    const onLeftSide = (petX + z.petW / 2) < z.textCenter;
    if (onLeftSide && delta > 0) {
      const limit = z.barrierLeft - z.petW;
      if (next >= limit) {
        next = limit;
        hitBarrier = true;
      }
    } else if (!onLeftSide && delta < 0) {
      const limit = z.barrierRight;
      if (next <= limit) {
        next = limit;
        hitBarrier = true;
      }
    }
  }

  // Wait for the off-screen portal gap before entering cleanly from the opposite side
  if (next <= -(z.petW + PORTAL_GAP_PX)) {
    next = z.footerW;
  } else if (next >= z.footerW + PORTAL_GAP_PX) {
    next = -z.petW;
  }

  petX = next;
  renderPetAt(petX);
  const isVisible = petX >= 4 && petX <= z.footerW - z.petW - 4;
  return { hitBarrier, isVisible, z };
}

function setSprite(src) {
  if (petSprite) petSprite.src = src;
}

function idleToSleep() {
  if (!pet || isAngry) return;
  setSprite("/static/resources/idle_to_sleep.webp");
  stateTimeout = setTimeout(sleep, 2800);
}

function sleep() {
  if (!pet || isAngry) return;
  setSprite("/static/resources/sleep.webp");
  stateTimeout = setTimeout(sleepToIdle, 4500);
}

function sleepToIdle() {
  if (!pet || isAngry) return;
  setSprite("/static/resources/sleep_to_idle.webp");
  stateTimeout = setTimeout(idle, 900);
}

function runWalkLoop({ direction, speed, totalSteps, tickMs, onComplete }) {
  clearPetTimers();
  let currentStep = 0;

  setSprite(
    direction === "right"
      ? "/static/resources/walk_right.webp"
      : "/static/resources/walk_left.webp"
  );

  const delta = direction === "right" ? speed : -speed;
  walkingInterval = setInterval(() => {
    const { hitBarrier, isVisible } = stepPet(delta);
    currentStep++;
    if (hitBarrier || (currentStep >= totalSteps && isVisible) || currentStep >= totalSteps + 40) {
      clearPetTimers();
      onComplete();
    }
  }, tickMs);
}

function walk(direction) {
  if (!pet || isAngry || prefersReducedMotion.matches) {
    idle();
    return;
  }
  runWalkLoop({
    direction,
    speed: 5,
    totalSteps: 55,
    tickMs: 90,
    onComplete: idle
  });
}

function pickNextDirection() {
  const z = getFooterZones();
  if (z.mode !== "split" || petX === null) {
    return Math.random() < 0.5 ? "left" : "right";
  }
  const onLeftSide = (petX + z.petW / 2) < z.textCenter;
  if (onLeftSide && petX >= z.barrierLeft - z.petW - 6) {
    return "left"; // Walk left through left wall portal to right side
  }
  if (!onLeftSide && petX <= z.barrierRight + 6) {
    return "right"; // Walk right through right wall portal to left side
  }
  return Math.random() < 0.5 ? "left" : "right";
}

function idle() {
  if (!pet) return;
  clearPetTimers();
  setSprite("/static/resources/idle.webp");
  if (prefersReducedMotion.matches) return;

  stateTimeout = setTimeout(() => {
    if (isAngry) return;
    const roll = Math.random();
    if (roll < 0.28) {
      idleToSleep();
    } else {
      walk(pickNextDirection());
    }
  }, 3200);
}

function playSound(src) {
  try {
    const audio = new Audio(src);
    audio.play().catch(() => {});
  } catch {
    // Ignore autoplay restrictions
  }
}

function showAngryCat() {
  if (!pet) return;
  isAngry = true;
  clearPetTimers();

  if (prefersReducedMotion.matches) {
    setSprite("/static/resources/idle.webp");
    stateTimeout = setTimeout(() => {
      isAngry = false;
      idle();
    }, 2400);
    return;
  }

  const z = getFooterZones();
  const direction = (z.mode === "split" && petX !== null && (petX + z.petW / 2) < z.textCenter)
    ? "left"
    : "right";

  runWalkLoop({
    direction,
    speed: 6,
    totalSteps: 44,
    tickMs: 85,
    onComplete: () => {
      isAngry = false;
      idle();
    }
  });
}

function playMeowSound() {
  if (isAngry) return;
  clickCount++;
  if (clickCount === 5) {
    playSound("/static/resources/angry.mp3");
    showAngryCat();
    clickCount = 0;
  } else {
    const randomMeow = meows[Math.floor(Math.random() * meows.length)];
    playSound(randomMeow);
  }
}

if (pet) {
  pet.addEventListener("click", playMeowSound);
  window.addEventListener("resize", () => {
    if (petX !== null) {
      const z = getFooterZones();
      petX = clampToSafeZone(petX, z);
      renderPetAt(petX);
    }
  });
  initPetPosition();
  idle();
}
