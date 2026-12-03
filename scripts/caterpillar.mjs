/*
▓█████▄  ██▀███           ▒█████  
▒██▀ ██▌▓██ ▒ ██▒        ▒██▒  ██▒
░██   █▌▓██ ░▄█ ▒        ▒██░  ██▒
░▓█▄   ▌▒██▀▀█▄          ▒██   ██░
░▒████▓ ░██▓ ▒██▒ ██▓    ░ ████▓▒░
 ▒▒▓  ▒ ░ ▒▓ ░▒▓░ ▒▓▒    ░ ▒░▒░▒░ 
 ░ ▒  ▒   ░▒ ░ ▒░ ░▒       ░ ▒ ▒░ 
 ░ ░  ░   ░░   ░  ░      ░ ░ ░ ▒  
   ░       ░       ░         ░ ░  
 ░                 ░              
 */
import * as utils from "./utils.mjs"
import { createSpider, moveSpider } from "./spider.mjs";

const MOD_NAME = "caterpillar";

const FLAG_LENGTH  = 'length';
const FLAG_ENABLED = 'enabled';
const FLAG_SPACING = 'spacing';

const FLAG_TAIL_INDEX = 'tail_index';
const FLAG_TAIL_ITEMS = 'tail_items';
const FLAG_HEAD_ID    = 'head_id';

const FLAG_BODY_TOKEN = 'body_token';
const FLAG_REAR_TOKEN = 'rear_token';

// Operation option marking updates made by this module, so they are not followed again
const FOLLOW_OPTION = 'caterpillarFollow';

// Movement IDs issued by this module, a second guard against segments following each other forever
const ownMovements = new Set();

/** Pending follow updates, one promise chain per caterpillar (keyed by head UUID) */
const queues = new Map();

/**
 * Run tasks for one caterpillar strictly one after the other, so that a quick
 * second movement reads the segment positions left behind by the first.
 * @param {String} key
 * @param {Function} task async function
 */
function enqueue(key, task){
  const next = (queues.get(key) ?? Promise.resolve())
    .then(task)
    .catch(err => console.error(`${MOD_NAME} |`, err));
  queues.set(key, next);
  next.then(()=>{ if (queues.get(key) === next) queues.delete(key); });
}

/** Segment spacing in pixels */
function getSpacing(token){
  const spacing = token.getFlag(MOD_NAME, FLAG_SPACING) || 1.0;
  return spacing * token.width * token.parent.grid.size;
}

/**
 * Find the caterpillar this token leads, if it is a head or a rear segment.
 * @param {TokenDocument} token
 * @returns {{head: TokenDocument, parts: TokenDocument[], isRear: Boolean}|null}
 */
function getCaterpillar(token){
  const isHead = !!token.getFlag(MOD_NAME, FLAG_ENABLED);
  const headId = isHead ? token.id : token.getFlag(MOD_NAME, FLAG_HEAD_ID);
  const head = headId ? token.parent.tokens.get(headId) : null;
  const tailIds = head?.getFlag(MOD_NAME, FLAG_TAIL_ITEMS);
  if (!tailIds?.length) return null;

  const isRear = !isHead && tailIds.at(-1) === token.id;
  if (!isHead && !isRear) return null;

  // Segments that were deleted by hand are skipped
  const parts = [head, ...tailIds.map(id => token.parent.tokens.get(id))].filter(p => p);
  return { head, parts, isRear };
}

/**
 * Move all other segments along the path that the leading token has just travelled.
 * @param {TokenDocument} leader The head or rear token that was moved
 * @param {Object} movement The movement operation passed to the moveToken hook
 */
async function follow(leader, movement){
  const caterpillar = getCaterpillar(leader);
  if (!caterpillar) return;
  const { parts, isRear } = caterpillar;

  // Order the segments starting at the leading end
  const chain = isRear ? parts.toReversed() : parts;
  const followers = chain.slice(1);
  if (chain[0].id !== leader.id || !followers.length) return;

  const path = [movement.origin, ...movement.passed.waypoints].map(p => ({x:p.x, y:p.y}));
  const trail = [
    ...path.reverse(),
    ...followers.map(t => ({x:t._source.x, y:t._source.y}))
  ];
  const places = utils.followTrail(trail, chain.length, getSpacing(caterpillar.head));
  if (!places) return;

  // The path tangent points towards the leading end. When the rear leads, face the other way.
  const turn = isRear ? 180 : 0;
  const rotationOf = (place, token) => place.angle === null ? token._source.rotation : (place.angle + turn) % 360;
  const { elevation, level } = movement.destination;

  const instructions = {};
  followers.forEach((token, i) => {
    const place = places[i+1];
    const movementId = foundry.utils.randomID();
    ownMovements.add(movementId);
    instructions[token.id] = {
      id: movementId,
      destination: {
        x: Math.round(place.x),
        y: Math.round(place.y),
        elevation,
        level,
        rotation: rotationOf(place, token)
      },
      constrainOptions: { ignoreWalls: true, ignoreCost: true }
    };
  });

  const options = { [FOLLOW_OPTION]: true };
  await Promise.all([
    leader.update({ rotation: rotationOf(places[0], leader) }, options),
    leader.parent.moveTokens(instructions, { ...options, autoRotate: false, showRuler: false, pan: false })
  ]);
}


// Token movement. Only the user who moved the token updates the other segments.
Hooks.on('moveToken', (token, movement, operation, user)=>{
  if (!user.isSelf || operation[FOLLOW_OPTION] || ownMovements.delete(movement.id)) return;

  if (token.getFlag(MOD_NAME, 'isSpider')){
    enqueue(token.uuid, ()=>moveSpider(token, movement.destination));
    return;
  }

  const caterpillar = getCaterpillar(token);
  if (caterpillar){
    enqueue(caterpillar.head.uuid, ()=>follow(token, movement));
  }
});


// Token rotation, only spiders react to this
Hooks.on('updateToken', (token, change, operation, userId)=>{
  if (userId !== game.user.id || operation[FOLLOW_OPTION]) return;
  if (change.rotation === undefined || change.x !== undefined || change.y !== undefined) return;
  if (token.getFlag(MOD_NAME, 'isSpider')){
    enqueue(token.uuid, ()=>moveSpider(token));
  }
});


// Delete token
Hooks.on('deleteToken', (token, options, userId)=>{
  if (!game.users.activeGM?.isSelf) return;

  const children = [
    ...(token.getFlag(MOD_NAME, FLAG_TAIL_ITEMS) ?? []),
    ...(token.getFlag(MOD_NAME, 'spiderLegs') ?? [])
  ].filter(id => token.parent.tokens.has(id));

  if (children.length){
    token.parent.deleteEmbeddedDocuments('Token', children);
  }
});


/** Create the body and rear tokens behind a newly placed head */
async function createTail(token){
  const spacing = getSpacing(token);
  const len = token.getFlag(MOD_NAME, FLAG_LENGTH);
  const tail = [];

  for (let i = 1; i <= len; ++i){
    const data = token.toObject();
    delete data._id;
    delete data._movementHistory;
    delete data.flags[MOD_NAME][FLAG_TAIL_ITEMS];
    Object.assign(data.flags[MOD_NAME], {
      tail: true,
      [FLAG_TAIL_INDEX]: i,
      [FLAG_ENABLED]: false,
      [FLAG_HEAD_ID]: token.id
    });
    data.y = Math.round(data.y + spacing*i);
    data.sort = data.sort - i; // Keep each segment below the one in front of it

    const img = token.getFlag(MOD_NAME, (i<len) ? FLAG_BODY_TOKEN : FLAG_REAR_TOKEN);
    if (img){
      data.texture.src = img;
      // A dynamic token ring would otherwise draw its own subject instead of this image
      if (data.ring) data.ring.enabled = false;
    }
    tail.push(data);
  }

  const created = await token.parent.createEmbeddedDocuments("Token", tail);
  await token.setFlag(MOD_NAME, FLAG_TAIL_ITEMS, created.map(t => t.id));
}


// Create token
Hooks.on('createToken', (token, options, userId)=>{
  if (!game.users.activeGM?.isSelf) return;

  if (token.getFlag(MOD_NAME, FLAG_ENABLED) && token.getFlag(MOD_NAME, FLAG_LENGTH)){
    createTail(token);
  }
  if (token.getFlag(MOD_NAME, "isSpider")){
    createSpider(token);
  }
});


// Settings:
Hooks.once("init", () => {
  game.settings.register(MOD_NAME, "snap_to_grid", {
    name: "Snap to grid",
    hint: "Should the tokens automatically snap to grid, or preserve length",
    scope: 'world',
    config: true,
    type: Boolean,
    default: false
  });
});


function createFormGroup(title, ...inputs){
  const group = document.createElement('div');
  group.classList.add('form-group', MOD_NAME);
  const label = document.createElement('label');
  label.textContent = title;
  const fields = document.createElement('div');
  fields.classList.add('form-fields');
  fields.append(...inputs);
  group.append(label, fields);
  return group;
}

function imageSelector(token, flagName, title){
  const picker = foundry.applications.elements.HTMLFilePickerElement.create({
    name: `flags.${MOD_NAME}.${flagName}`,
    type: "imagevideo",
    value: token.flags?.[MOD_NAME]?.[flagName] ?? ""
  });
  return createFormGroup(title, picker);
}

function numberInput(token, flagName, defaultValue, step){
  const input = document.createElement('input');
  input.name = `flags.${MOD_NAME}.${flagName}`;
  input.type = 'number';
  input.step = step;
  input.value = token.flags?.[MOD_NAME]?.[flagName] || defaultValue;
  return input;
}

function inlineLabel(text){
  const label = document.createElement('label');
  label.textContent = text;
  return label;
}


/** Add our fields to the token configuration of a placed token or a prototype token */
function renderConfig(app, element){
  if (!game.user.isGM) return;

  const token = app.token;
  const identity = element.querySelector(".tab[data-tab='identity']");
  const appearance = element.querySelector(".tab[data-tab='appearance']");
  if (!identity || !appearance) return;

  // Parts can be re-rendered, don't add the fields twice
  if (!identity.querySelector(`.form-group.${MOD_NAME}`)){
    const enable = document.createElement("input");
    enable.name = `flags.${MOD_NAME}.${FLAG_ENABLED}`;
    enable.type = 'checkbox';
    enable.title = 'Enable caterpillar control on this token.';
    enable.checked = !!token.flags?.[MOD_NAME]?.[FLAG_ENABLED];

    identity.append(createFormGroup("Caterpillar",
      inlineLabel("Enable"), enable,
      inlineLabel("Length"), numberInput(token, FLAG_LENGTH, 10, 1),
      inlineLabel("Spacing"), numberInput(token, FLAG_SPACING, .75, .05)
    ));
  }

  if (!appearance.querySelector(`.form-group.${MOD_NAME}`)){
    appearance.append(
      imageSelector(token, FLAG_BODY_TOKEN, "Token for Caterpillar body"),
      imageSelector(token, FLAG_REAR_TOKEN, "Token for Caterpillar rear")
    );
  }

  app.setPosition();
}

Hooks.on("renderTokenConfig", renderConfig);
Hooks.on("renderPrototypeTokenConfig", renderConfig);
