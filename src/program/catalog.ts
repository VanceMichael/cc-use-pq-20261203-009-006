import {
    conflict, find, insert, interval, levels, overlapping, refuse, same,
    type Coach, type Minute, type Product, type State, type Venue,
} from '../model.js';

export function addVenue(state: State, value: Omit<Venue, 'closed'>) {
    return insert(state.venues, value.id, { ...value, closed: [] });
}

export function putCoach(state: State, value: Coach) {
    if (value.endorsements.length !== same(value.endorsements).length) {
        refuse('repeated_endorsement', '教练技能重复');
    }
    const ordered = value.availability.slice().sort((a,b) => a.from - b.from);
    let prior: typeof ordered[number] | undefined;
    for (const window of ordered) {
        interval(window.from, window.to);
        if (prior && overlapping(prior,window)) {
            refuse('duplicate_shift', '教练在岗区间彼此交叠');
        }
        prior = window;
    }
    if (Object.hasOwn(state.coaches,value.id)) {
        for (const lesson of Object.values(state.lessons)) {
            if (!['open','running'].includes(lesson.status) || !lesson.coaches.includes(value.id)) {
                continue;
            }
            if (!canTeach(value,lesson.product,lesson.start,lesson.end)) {
                conflict('assigned_shift', '教练仍承担该时段已有课程 ' + lesson.id);
            }
        }
    }
    const saved = { ...value, availability: ordered };
    state.coaches[value.id] = saved;
    return saved;
}

export function canTeach(coach: Coach, product: Product, from: Minute, to: Minute) {
    if (!coach.endorsements.includes(product.track)
        || levels.indexOf(coach.highest) < levels.indexOf(product.minimumLevel)) {
        return false;
    }
    return coach.availability.some(window => window.from <= from && window.to >= to);
}

export function saveProduct(state: State, current: number, spec: Omit<Product, 'version'>) {
    const versions = Object.hasOwn(state.products,spec.id) ? state.products[spec.id] : [];
    if (current !== versions.length) {
        conflict('product_revision', '课型已发布了更新的版本');
    }
    if (spec.stageWeights.length !== spec.stageLabels.length || !spec.stageWeights.length) {
        refuse('stage_count', '每项教学阶段须有计费权重');
    }
    if (same(spec.stageLabels).length !== spec.stageLabels.length) {
        refuse('stage_labels', '课程阶段名称不可重复');
    }
    if (spec.stageWeights.reduce((a,b) => a + b,0) !== 10000) {
        refuse('weights', '整课的教学权重须合计 10000');
    }
    if (spec.lateBps > spec.noShowBps) {
        refuse('fees', '临时退出的费用不能高于缺勤费用');
    }
    if (spec.perCoach > spec.seatMaximum) {
        refuse('ratio', '每位教练的名额上限超过课型总人数');
    }
    const product: Product = { ...structuredClone(spec), version:current + 1 };
    state.products[spec.id] = [...versions,product];
    return product;
}

export function chooseProduct(state: State, id: string, version?: number): Product {
    const versions = find(state.products,id,'product');
    const value = version === undefined ? versions.at(-1) : versions.find(item => item.version === version);
    if (!value) {
        refuse('product_version', '指定的课型版本未发布');
    }
    return structuredClone(value);
}

export function closeVenue(state: State, id: string, from: Minute, to: Minute, reason: string, now: Minute) {
    const venue = find(state.venues,id,'venue');
    const window = interval(from,to);
    if (from < now) {
        refuse('past_closure', '场地关闭时间不能回填到过去');
    }
    if (venue.closed.some(value => overlapping(value,window))) {
        conflict('overlapping_closure', '场地已有重叠的关闭计划');
    }
    const clashes = Object.values(state.lessons).filter(lesson => lesson.venue === id
        && lesson.status !== 'cancelled' && lesson.status !== 'closed'
        && overlapping({from:lesson.start,to:lesson.end},window));
    if (clashes.length) {
        conflict('scheduled_lessons', '须先办理受影响的课程 ' + clashes.map(value => value.id).join(','));
    }
    venue.closed.push({from,to,reason});
    venue.closed.sort((a,b) => a.from - b.from);
    return venue;
}

export function removeClosure(state: State, id: string, from: Minute, now: Minute) {
    const venue = find(state.venues,id,'venue');
    const pos = venue.closed.findIndex(item => item.from === from);
    if (pos < 0) {
        refuse('closure_missing','找不到待撤销关闭时段');
    }
    if (venue.closed[pos].from <= now) {
        conflict('closure_started','已开始的关闭时段保留为历史记录');
    }
    return venue.closed.splice(pos,1)[0];
}
