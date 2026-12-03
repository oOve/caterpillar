const angles = [20, 75, 105, 150,  210,255,295,330 ];
const radii =  [2.0, 1.5,1.5, 2.0, 2.0, 1.5,1.5, 2.0];

const LEG_IMAGE  = 'characters/spider_shoe.png';
const LIMB_IMAGE = 'characters/spider_leg.png';

function degToRad(deg) {
    return deg * (Math.PI / 180.0);
}

/** Top-left positions of the eight feet around the centre point `pos` */
function getLegs(sz, pos, rot){
    return angles.map((a, i) => {
        const r = degToRad(a - rot);
        return {x: Math.round(Math.sin(r)*sz*radii[i] + pos.x - sz/2),
                y: Math.round(Math.cos(r)*sz*radii[i] + pos.y - sz/2)};
    });
}

export async function createSpider(token){
    const sz = token.parent.grid.size;
    const legData = getLegs(sz, token.getCenterPoint(), token.rotation).map((pos, i) => ({
        ...pos,
        name: `${token.name} leg ${i+1}`,
        actorId: token.actorId,
        texture: {src: LEG_IMAGE},
        elevation: token.elevation,
        level: token.level
    }));

    const legs = await token.parent.createEmbeddedDocuments('Token', legData);
    await token.setFlag("caterpillar", "spiderLegs", legs.map(t => t.id));

    // Drawing the limbs needs the Sequencer module
    if (!globalThis.Sequence) return;
    for (const leg of legs){
        new Sequence()
        .effect()
            .file(LIMB_IMAGE)
            .attachTo(token)
            .stretchTo(leg, { attachTo: true })
            .template({ gridSize: sz })
            .tilingTexture()
            .scale(0.5)
            .belowTokens()
            .persist()
        .play();
    }
}

/**
 * Step the feet to their places around the body, every other foot at a time.
 * @param {TokenDocument} token The spider body
 * @param {Object} [destination] Where the body moved to, defaults to its current position
 */
export async function moveSpider(token, destination){
    const legIds = token.getFlag('caterpillar', 'spiderLegs');
    if (!legIds?.length) return;

    const center = token.getCenterPoint(destination ?? token._source);
    const targets = getLegs(token.parent.grid.size, center, token._source.rotation);
    const odd = token.getFlag('caterpillar', 'odd') ? 1 : 0;
    await token.setFlag('caterpillar', 'odd', !odd);

    for (const group of [odd, 1-odd]){
        const instructions = {};
        legIds.forEach((id, i) => {
            if (i%2 !== group || !token.parent.tokens.has(id)) return;
            instructions[id] = {
                destination: {...targets[i], elevation: token.elevation, level: token.level},
                constrainOptions: {ignoreWalls: true, ignoreCost: true}
            };
        });
        await token.parent.moveTokens(instructions,
            {caterpillarFollow: true, autoRotate: false, showRuler: false, pan: false});
    }
}
