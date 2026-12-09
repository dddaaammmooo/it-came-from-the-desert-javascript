'use strict';
// tests/play/drivers/random.js - RandomDayEvent's draw cannot be steered:
// its outcome (Events[flag], RandomEventDone) is in the start save already
// (pathways.py seed_save), so there is nothing to do.
module.exports = {family: 'random', handles: {random: async () => {}}};
