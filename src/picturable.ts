// Ogden’s Basic English, Things: 200 Picturable words (plough/plow listed as one entry).
export const picturableWords = [
  'angle', 'ant', 'apple', 'arch', 'arm', 'army', 'baby', 'bag', 'ball', 'band', 'basin', 'basket',
  'bath', 'bed', 'bee', 'bell', 'berry', 'bird', 'blade', 'board', 'boat', 'bone', 'book', 'boot',
  'bottle', 'box', 'boy', 'brain', 'brake', 'branch', 'brick', 'bridge', 'brush', 'bucket', 'bulb',
  'button', 'cake', 'camera', 'card', 'cart', 'carriage', 'cat', 'chain', 'cheese', 'chest', 'chin',
  'church', 'circle', 'clock', 'cloud', 'coat', 'collar', 'comb', 'cord', 'cow', 'cup', 'curtain',
  'cushion', 'dog', 'door', 'drain', 'drawer', 'dress', 'drop', 'ear', 'egg', 'engine', 'eye',
  'face', 'farm', 'feather', 'finger', 'fish', 'flag', 'floor', 'fly', 'foot', 'fork', 'fowl',
  'frame', 'garden', 'girl', 'glove', 'goat', 'gun', 'hair', 'hammer', 'hand', 'hat', 'head',
  'heart', 'hook', 'horn', 'horse', 'hospital', 'house', 'island', 'jewel', 'kettle', 'key', 'knee',
  'knife', 'knot', 'leaf', 'leg', 'library', 'line', 'lip', 'lock', 'map', 'match', 'monkey',
  'moon', 'mouth', 'muscle', 'nail', 'neck', 'needle', 'nerve', 'net', 'nose', 'nut', 'office',
  'orange', 'oven', 'parcel', 'pen', 'pencil', 'picture', 'pig', 'pin', 'pipe', 'plane', 'plate',
  'plough', 'pocket', 'pot', 'potato', 'prison', 'pump', 'rail', 'rat', 'receipt', 'ring', 'rod',
  'roof', 'root', 'sail', 'school', 'scissors', 'screw', 'seed', 'sheep', 'shelf', 'ship', 'shirt',
  'shoe', 'skin', 'skirt', 'snake', 'sock', 'spade', 'sponge', 'spoon', 'spring', 'square', 'stamp',
  'star', 'station', 'stem', 'stick', 'stocking', 'stomach', 'store', 'street', 'sun', 'table',
  'tail', 'thread', 'throat', 'thumb', 'ticket', 'toe', 'tongue', 'tooth', 'town', 'train', 'tray',
  'tree', 'trousers', 'umbrella', 'wall', 'watch', 'wheel', 'whip', 'whistle', 'window', 'wing',
  'wire', 'worm'
];

// Entries retained for practice and excluded from the daily draw.
const dailyExclusions: Partial<Record<string, string>> = {
  arch: 'multiple common senses',
  band: 'multiple common senses',
  basin: 'multiple common senses',
  bath: 'multiple common senses',
  board: 'multiple common senses',
  bulb: 'multiple common senses',
  chest: 'multiple common senses',
  drain: 'multiple common senses',
  drop: 'multiple common senses',
  fowl: 'uncertain everyday label',
  frame: 'multiple common senses',
  horn: 'multiple common senses',
  match: 'multiple common senses',
  nail: 'multiple common senses',
  nut: 'multiple common senses',
  parcel: 'uncertain category',
  picture: 'uncertain category',
  pipe: 'multiple common senses',
  plane: 'multiple common senses',
  rail: 'multiple common senses',
  spring: 'multiple common senses',
  square: 'multiple common senses',
  whip: 'multiple common senses',
};

export const dailyWords = picturableWords.filter(word => !dailyExclusions[word]);
