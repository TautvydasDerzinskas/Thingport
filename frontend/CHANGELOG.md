# Thingport frontend changelog

# [thingport-frontend-v1.10.1](https://github.com/Thingport/Thingport/compare/thingport-frontend-v1.10.0...thingport-frontend-v1.10.1) (2026-12-21)


### Bug Fixes

* point repository links at the Thingport organization ([#578](https://github.com/Thingport/Thingport/issues/578)) ([dd94808](https://github.com/Thingport/Thingport/commit/dd94808cd97004c8b05b631cd2f7e4804c9f9d92))

# [thingport-frontend-v1.10.0](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-frontend-v1.9.1...thingport-frontend-v1.10.0) (2026-12-20)


### Bug Fixes

* a failed script-only repair stays repairable, and an import answers its primary file ([9b2cc4a](https://github.com/TautvydasDerzinskas/Thingport/commit/9b2cc4a75e0af44131278fbde35232b1456ceb83))
* admin storage settings save in order ([#534](https://github.com/TautvydasDerzinskas/Thingport/issues/534)) ([de9ac5b](https://github.com/TautvydasDerzinskas/Thingport/commit/de9ac5b2c7c9d5cbadda76bba4f9011e93d29a3c))
* **dashboard:** dragging a panel onto one of its size swaps them, and new widgets go on top ([#529](https://github.com/TautvydasDerzinskas/Thingport/issues/529)) ([6eed983](https://github.com/TautvydasDerzinskas/Thingport/commit/6eed9836562d0741b4f9ee8619892b62adf167cb))
* models with no model files show and work everywhere ([3488fb0](https://github.com/TautvydasDerzinskas/Thingport/commit/3488fb0b1fdeb899c8250f9abe3bf3c8d5bc65d9))
* **models:** an old link's unknown sort lists in the default order, not its direction ([e26fb4d](https://github.com/TautvydasDerzinskas/Thingport/commit/e26fb4d0a4dd3963a2431a51d68cd33675b960e7))
* **publish:** quiet notes in place of warning boxes, and a real photos note on Pictures ([#533](https://github.com/TautvydasDerzinskas/Thingport/issues/533)) ([35eed07](https://github.com/TautvydasDerzinskas/Thingport/commit/35eed0768869ef00598c771dee712925afa667e0))
* **search:** list partners' matching models in the search box ([cfc7b0e](https://github.com/TautvydasDerzinskas/Thingport/commit/cfc7b0ec87b346dc3a53c69459f89f909dd55646))
* **selection:** clear a partial selection in one click from the count chip ([#532](https://github.com/TautvydasDerzinskas/Thingport/issues/532)) ([9d902e5](https://github.com/TautvydasDerzinskas/Thingport/commit/9d902e5be984ec4db6d1aaf3df515e501e8e7984))
* **storage:** adds and removals follow a rename that ran first; file actions match the server ([#535](https://github.com/TautvydasDerzinskas/Thingport/issues/535)) ([15260f6](https://github.com/TautvydasDerzinskas/Thingport/commit/15260f6da3d29e3ef128ff4fc38e3d5ba5c1bd53))
* **thingiverse:** download files again, and import NSFW things through Grab or your own sign-in ([#528](https://github.com/TautvydasDerzinskas/Thingport/issues/528)) ([15ccf8e](https://github.com/TautvydasDerzinskas/Thingport/commit/15ccf8e7659cedf520c7665ee9ce82f16a0df8a4)), closes [#470](https://github.com/TautvydasDerzinskas/Thingport/issues/470)
* **ui:** stop visually hidden labels widening menus and the splash loader ([d23da7a](https://github.com/TautvydasDerzinskas/Thingport/commit/d23da7a3eb59ebed38b539c203a3427b9b98780c))


### Features

* an Include supporting files switch on imports, and MakerWorld's profile extras ([#557](https://github.com/TautvydasDerzinskas/Thingport/issues/557)) ([0b78de6](https://github.com/TautvydasDerzinskas/Thingport/commit/0b78de6794f8b62b462b96b8994c98d4c446c6e5))
* **explore:** search shared models and collections on Explore ([#573](https://github.com/TautvydasDerzinskas/Thingport/issues/573)) ([01d4273](https://github.com/TautvydasDerzinskas/Thingport/commit/01d42732be7b1ef9d0ae8dd6589eaeda333666dd))
* Free up space deletes supporting files by kind and format, with a dry run by person ([#565](https://github.com/TautvydasDerzinskas/Thingport/issues/565)) ([1376cb5](https://github.com/TautvydasDerzinskas/Thingport/commit/1376cb5900910fa3a4f97fa4af26ee2dee65598a))
* imports keep a site's other files within a storage limit, starting with Thingiverse ([#538](https://github.com/TautvydasDerzinskas/Thingport/issues/538)) ([5ab0d05](https://github.com/TautvydasDerzinskas/Thingport/commit/5ab0d053a4a8fbc67e67dc973093040d92883649))
* imports list the site files they left out ([#539](https://github.com/TautvydasDerzinskas/Thingport/issues/539)) ([e4f242e](https://github.com/TautvydasDerzinskas/Thingport/commit/e4f242ee87e6b0293059a01682d8cb563454a2e9))
* keep designs that are only scripts, CAD or sliced files ([#527](https://github.com/TautvydasDerzinskas/Thingport/issues/527)) ([1435fef](https://github.com/TautvydasDerzinskas/Thingport/commit/1435feff52cd67c9e62303bfd7b3f3329c998615))
* MakerOnline's extras, signed by Grab within time limits, and restored through it ([#561](https://github.com/TautvydasDerzinskas/Thingport/issues/561)) ([6376b44](https://github.com/TautvydasDerzinskas/Thingport/commit/6376b44339f4b82461f8f23c51fb1840a23d1e51)), closes [#76](https://github.com/TautvydasDerzinskas/Thingport/issues/76)
* **models:** filter models by whether they were printed instead of sorting by print count ([cbecaeb](https://github.com/TautvydasDerzinskas/Thingport/commit/cbecaeb472815ed3f9485f7a49b1606782946d95))
* **release-notes:** seasonal winter decor for What's new, the blog and release pictures ([cc1e5f7](https://github.com/TautvydasDerzinskas/Thingport/commit/cc1e5f79a2c413df24d96e7e24070ac7718a4924))
* restore or remove missing supporting files across the library ([#553](https://github.com/TautvydasDerzinskas/Thingport/issues/553)) ([0a7717a](https://github.com/TautvydasDerzinskas/Thingport/commit/0a7717a536afafb4e175b60906143c5ee5c56975))
* run Thingport in one container, with one version for the backend and frontend ([#559](https://github.com/TautvydasDerzinskas/Thingport/issues/559)) ([4ccdd4e](https://github.com/TautvydasDerzinskas/Thingport/commit/4ccdd4e00a80611c890f30cd34dad8cbdeef49b3)), closes [#560](https://github.com/TautvydasDerzinskas/Thingport/issues/560)
* set the upload size limit once, with UPLOAD_MAX_MB in .env ([#550](https://github.com/TautvydasDerzinskas/Thingport/issues/550)) ([f372ed1](https://github.com/TautvydasDerzinskas/Thingport/commit/f372ed1c414d27f6188a49b4869cdc65fc7fa006)), closes [#547](https://github.com/TautvydasDerzinskas/Thingport/issues/547)
* show missing supporting files, and restore them from their source or remove them ([#549](https://github.com/TautvydasDerzinskas/Thingport/issues/549)) ([2261a65](https://github.com/TautvydasDerzinskas/Thingport/commit/2261a6551285d196c07dec96208c0f3d6c16f1d9))
* show the slicer settings an uploaded 3MF holds, from Bambu, PrusaSlicer and Cura projects ([#554](https://github.com/TautvydasDerzinskas/Thingport/issues/554)) ([77f3f91](https://github.com/TautvydasDerzinskas/Thingport/commit/77f3f91aa04d5fdcdc4fcd36edee7e17f795bd71)), closes [#551](https://github.com/TautvydasDerzinskas/Thingport/issues/551)
* **studio:** side panels that dock to any side or float, and profiles drawn as boxes ([#537](https://github.com/TautvydasDerzinskas/Thingport/issues/537)) ([0339d90](https://github.com/TautvydasDerzinskas/Thingport/commit/0339d908519ab6c927883bb6c0412dda08f4df44))
* the server plans how zips, zip links and the consume folder's folders become models ([#563](https://github.com/TautvydasDerzinskas/Thingport/issues/563)) ([3a29075](https://github.com/TautvydasDerzinskas/Thingport/commit/3a290751b55390b5af64ea1b935f14eaf53f3b84))
* the storage browser finds, sizes and acts on files ([#566](https://github.com/TautvydasDerzinskas/Thingport/issues/566)) ([17a0387](https://github.com/TautvydasDerzinskas/Thingport/commit/17a0387c64d9fed81a7a98fddfbeb8471ce54cad))
* the upload picker takes any file, and sliced files show their slicer's picture ([#530](https://github.com/TautvydasDerzinskas/Thingport/issues/530)) ([57784e8](https://github.com/TautvydasDerzinskas/Thingport/commit/57784e8a7d728fe56ef9ae512d4f499fe945c622))
* uploaded zips are read on the server, with one "Import as" choice for files, folders and zips ([#564](https://github.com/TautvydasDerzinskas/Thingport/issues/564)) ([7b85ee1](https://github.com/TautvydasDerzinskas/Thingport/commit/7b85ee13ae8f87a1ca5c0923c8233b3f2e88b23e))

# [thingport-frontend-v1.9.1](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-frontend-v1.9.0...thingport-frontend-v1.9.1) (2026-12-09)


### Bug Fixes

* **printables:** import with the user's Printables sign-in, now that its files need one ([7705b61](https://github.com/TautvydasDerzinskas/Thingport/commit/7705b6184239c0f5ed1604236021336f6b14e2a0)), closes [#541](https://github.com/TautvydasDerzinskas/Thingport/issues/541)
* **printables:** show on its tile whether Thingport has the user's Printables sign-in ([ffe66c4](https://github.com/TautvydasDerzinskas/Thingport/commit/ffe66c4386cac01442eb1403fe9546f3336b4b76))

# [thingport-frontend-v1.9.0](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-frontend-v1.8.0...thingport-frontend-v1.9.0) (2026-12-07)


### Bug Fixes

* **adapter:** read conditions, lists, quotes and build items as the slicers do ([#508](https://github.com/TautvydasDerzinskas/Thingport/issues/508)) ([235a7da](https://github.com/TautvydasDerzinskas/Thingport/commit/235a7da4429fc1182792615b18044a9227c9d73b))
* an older answer never undoes a newer change ([#492](https://github.com/TautvydasDerzinskas/Thingport/issues/492)) ([a03541f](https://github.com/TautvydasDerzinskas/Thingport/commit/a03541ffffb16b397213343ef9216d2876ab7e3e))
* **frontend:** paint the saved theme on load instead of light first ([#515](https://github.com/TautvydasDerzinskas/Thingport/issues/515)) ([878f4bd](https://github.com/TautvydasDerzinskas/Thingport/commit/878f4bd11e74b07b642779eb70388ca4dde0bf3e))
* give the Homepage template the same "Thingport Blog" title as the others ([#449](https://github.com/TautvydasDerzinskas/Thingport/issues/449)) ([e920837](https://github.com/TautvydasDerzinskas/Thingport/commit/e92083767d83902993df1f98ec6226fb5bb4cd4a))
* **i18n:** polish newer German strings ([#450](https://github.com/TautvydasDerzinskas/Thingport/issues/450)) ([a70eb47](https://github.com/TautvydasDerzinskas/Thingport/commit/a70eb473b822cbf28d423cf95f10e510190ecb66))
* **publish:** count a description as the site gets it; keep the words of raw HTML blocks ([#507](https://github.com/TautvydasDerzinskas/Thingport/issues/507)) ([f2bb085](https://github.com/TautvydasDerzinskas/Thingport/commit/f2bb08522dd75d6938d5976d168b026f5493fe56))
* **publish:** read each file where it is as it's sent; refuse a description of only pictures ([#498](https://github.com/TautvydasDerzinskas/Thingport/issues/498)) ([f35835a](https://github.com/TautvydasDerzinskas/Thingport/commit/f35835a31259ded356499ebc29faeb217f15b687))
* show a partner's model description under its pictures, supporting files in a tab, as on a local model ([#477](https://github.com/TautvydasDerzinskas/Thingport/issues/477)) ([d50cdee](https://github.com/TautvydasDerzinskas/Thingport/commit/d50cdee9d11db4e4fd69e78cc8f4dfe86fffcf5b))
* show scroll arrows on dashboard tabs that don't fit their panel ([#447](https://github.com/TautvydasDerzinskas/Thingport/issues/447)) ([ec4b6ca](https://github.com/TautvydasDerzinskas/Thingport/commit/ec4b6ca75e8ff5d68d97bf15df73bd8899ca9b2b))
* stage uploads on the storage disk, and store supporting files before their rows ([#476](https://github.com/TautvydasDerzinskas/Thingport/issues/476)) ([134833b](https://github.com/TautvydasDerzinskas/Thingport/commit/134833b04b0104af16377b8ba47f80ce56ada48e))
* **studio:** address review of plate hiding and the panel resize ([877ad51](https://github.com/TautvydasDerzinskas/Thingport/commit/877ad5140a502286d83977bc439e7a666477c043))
* **studio:** write touching bodies as one multi-part object in 3MFs ([#463](https://github.com/TautvydasDerzinskas/Thingport/issues/463)) ([a0745b4](https://github.com/TautvydasDerzinskas/Thingport/commit/a0745b4e2f55140d1138a3db46bbc1b8751208a0)), closes [#50](https://github.com/TautvydasDerzinskas/Thingport/issues/50)
* tell the user when their dashboard couldn't be saved ([#453](https://github.com/TautvydasDerzinskas/Thingport/issues/453)) ([514cc6c](https://github.com/TautvydasDerzinskas/Thingport/commit/514cc6c91b11616782096b991281e8708a464d1b))
* **tools:** a lent model shuts the moment its writer stops letting people print theirs ([#517](https://github.com/TautvydasDerzinskas/Thingport/issues/517)) ([438c227](https://github.com/TautvydasDerzinskas/Thingport/commit/438c227c0f07be7670f323040daa20d1582bfc32))


### Features

* add, rename and change the role of a model's files, one request each ([#499](https://github.com/TautvydasDerzinskas/Thingport/issues/499)) ([2eb4504](https://github.com/TautvydasDerzinskas/Thingport/commit/2eb45043ffb132b145d67fb3420ccf2d415a4738))
* allow admins to disable email/password auth ([#459](https://github.com/TautvydasDerzinskas/Thingport/issues/459)) ([087fb20](https://github.com/TautvydasDerzinskas/Thingport/commit/087fb2027a317cf7171cea8fd5c6fbdf6d1651df))
* **authors:** let an admin edit an author's name, bio and links    ([#506](https://github.com/TautvydasDerzinskas/Thingport/issues/506)) ([aa43bcd](https://github.com/TautvydasDerzinskas/Thingport/commit/aa43bcd5255b895557949f6efabeafaf7932f6a7))
* **chats:** join public rooms on connected instances ([#479](https://github.com/TautvydasDerzinskas/Thingport/issues/479)) ([d3b980d](https://github.com/TautvydasDerzinskas/Thingport/commit/d3b980d9a2ead5a11f30807ceb8d26eaa002129e))
* explain the seasonal logo in a card on hover, in the app and Grab's popup ([#518](https://github.com/TautvydasDerzinskas/Thingport/issues/518)) ([43f85ea](https://github.com/TautvydasDerzinskas/Thingport/commit/43f85ea9f14d5685e3fca4a9b687546cdd8ea610))
* generate pictures of a model on real surfaces ([#462](https://github.com/TautvydasDerzinskas/Thingport/issues/462)) ([5dc9339](https://github.com/TautvydasDerzinskas/Thingport/commit/5dc9339a806973bf110fa80b57a2bc0efd22fc51))
* import from Redpah, its free models and the ones you bought, and your likes ([#503](https://github.com/TautvydasDerzinskas/Thingport/issues/503)) ([cd60217](https://github.com/TautvydasDerzinskas/Thingport/commit/cd60217cbf25a981a7191f9d405c6c107e7f74e1))
* import from YouMagine, its free, giveaway and bought designs, and your wishlist ([#502](https://github.com/TautvydasDerzinskas/Thingport/issues/502)) ([fe505a0](https://github.com/TautvydasDerzinskas/Thingport/commit/fe505a0629ee51a19098f848416f5b0e4b5e8f76))
* manage supporting files on the model page and in Edit model ([#516](https://github.com/TautvydasDerzinskas/Thingport/issues/516)) ([3a53bec](https://github.com/TautvydasDerzinskas/Thingport/commit/3a53beccc9c28240cf6e200c9b7604a877ba0606))
* **models:** allow renaming model files ([#457](https://github.com/TautvydasDerzinskas/Thingport/issues/457)) ([989e491](https://github.com/TautvydasDerzinskas/Thingport/commit/989e49106d8a3096913661d454325115c5388879))
* **models:** record completed prints from the model page ([#504](https://github.com/TautvydasDerzinskas/Thingport/issues/504)) ([3f63e4a](https://github.com/TautvydasDerzinskas/Thingport/commit/3f63e4a17644e2c56854dc91c4142ae30aa07755))
* **models:** show whether a model is printed, and ask after a download ([#509](https://github.com/TautvydasDerzinskas/Thingport/issues/509)) ([1787fe9](https://github.com/TautvydasDerzinskas/Thingport/commit/1787fe9d13004329d6c19bac71ea88228bb2daba))
* **publish:** make eufyMake Studio projects in the 3MF check ([#486](https://github.com/TautvydasDerzinskas/Thingport/issues/486)) ([841fe1e](https://github.com/TautvydasDerzinskas/Thingport/commit/841fe1e9eb8a78639e8c0a29fad8c1e28ffe39b0))
* **publish:** publish models to Creality Cloud ([#467](https://github.com/TautvydasDerzinskas/Thingport/issues/467)) ([3a672a2](https://github.com/TautvydasDerzinskas/Thingport/commit/3a672a2f445df548f362a153b428324b078fb18d)), closes [#50](https://github.com/TautvydasDerzinskas/Thingport/issues/50) [#468](https://github.com/TautvydasDerzinskas/Thingport/issues/468)
* **publish:** publish models to eufyMake ([#488](https://github.com/TautvydasDerzinskas/Thingport/issues/488)) ([01e255b](https://github.com/TautvydasDerzinskas/Thingport/commit/01e255b88a1ecb366b0fb08a70e5417f9f92e43f)), closes [#498](https://github.com/TautvydasDerzinskas/Thingport/issues/498)
* **publish:** publish models to MakerOnline ([#491](https://github.com/TautvydasDerzinskas/Thingport/issues/491)) ([b8bb378](https://github.com/TautvydasDerzinskas/Thingport/commit/b8bb378e226920c8055d9dc4ad8b52b9ab0ea4a6))
* **publish:** publish models to MakerWorld ([#465](https://github.com/TautvydasDerzinskas/Thingport/issues/465)) ([3611ce1](https://github.com/TautvydasDerzinskas/Thingport/commit/3611ce1b758c10c8482fbfb21eb03642d757fbe3)), closes [#50](https://github.com/TautvydasDerzinskas/Thingport/issues/50)
* **publish:** publish models to NexPrint ([#469](https://github.com/TautvydasDerzinskas/Thingport/issues/469)) ([636881a](https://github.com/TautvydasDerzinskas/Thingport/commit/636881a0faddca6cf09dc0009cd4c761d816c70d)), closes [#50](https://github.com/TautvydasDerzinskas/Thingport/issues/50) [#468](https://github.com/TautvydasDerzinskas/Thingport/issues/468)
* **publish:** publish models to Printables ([#466](https://github.com/TautvydasDerzinskas/Thingport/issues/466)) ([2d01de2](https://github.com/TautvydasDerzinskas/Thingport/commit/2d01de2502ff389b67da5fb633e6029a6bb56de3)), closes [#50](https://github.com/TautvydasDerzinskas/Thingport/issues/50)
* **publish:** publish models to QIDI Maker ([#473](https://github.com/TautvydasDerzinskas/Thingport/issues/473)) ([1d6e3ca](https://github.com/TautvydasDerzinskas/Thingport/commit/1d6e3ca015154200e30e94e6545d99d590bc110a))
* **publish:** publish models to Snapmaker Space ([#480](https://github.com/TautvydasDerzinskas/Thingport/issues/480)) ([316ea38](https://github.com/TautvydasDerzinskas/Thingport/commit/316ea388c1c4fe66776eddfc3e26f3166028f9f2))
* **publish:** publish models to Thingiverse ([#496](https://github.com/TautvydasDerzinskas/Thingport/issues/496)) ([35c3738](https://github.com/TautvydasDerzinskas/Thingport/commit/35c3738db9934f7ce821bf3cf396bbf51cb93dbd))
* **publish:** publish models to VoxelShare ([#475](https://github.com/TautvydasDerzinskas/Thingport/issues/475)) ([971a7ba](https://github.com/TautvydasDerzinskas/Thingport/commit/971a7ba9faf77d6714053bb20d98142890f5e98c))
* **publish:** show a model's pages on other sites, beside its source ([#464](https://github.com/TautvydasDerzinskas/Thingport/issues/464)) ([6189c10](https://github.com/TautvydasDerzinskas/Thingport/commit/6189c1086537809915dc6afab617f9e9b3b1c584)), closes [#50](https://github.com/TautvydasDerzinskas/Thingport/issues/50)
* **studio:** float the Parameters panel over the view, with a pin to dock it as a tab ([#514](https://github.com/TautvydasDerzinskas/Thingport/issues/514)) ([abce93f](https://github.com/TautvydasDerzinskas/Thingport/commit/abce93f88b7bb099f060a5394c7bd564bc2c9933)), closes [#511](https://github.com/TautvydasDerzinskas/Thingport/issues/511) [#511](https://github.com/TautvydasDerzinskas/Thingport/issues/511)
* **studio:** name new designs, pick the plate a saved model is pictured by, delete full plates ([3074af7](https://github.com/TautvydasDerzinskas/Thingport/commit/3074af732ccc55a26bdec19fe11402ccef61e9d4))
* **studio:** organize designs into print profiles ([#460](https://github.com/TautvydasDerzinskas/Thingport/issues/460)) ([7864811](https://github.com/TautvydasDerzinskas/Thingport/commit/786481164eaa03b60c13cf3721da0c4fff57084e))
* **studio:** reorder build plates and hide them from saves and exports ([5d8b120](https://github.com/TautvydasDerzinskas/Thingport/commit/5d8b1202f53e6f11d0634047c6a922a8559c0f95))
* **studio:** widen the Objects / Plates panel by dragging its edge ([427d17a](https://github.com/TautvydasDerzinskas/Thingport/commit/427d17abae1f345a14c0426485dbf02b32a79579))
* **thingiverse:** each user can connect their own Thingiverse account ([#495](https://github.com/TautvydasDerzinskas/Thingport/issues/495)) ([1f60324](https://github.com/TautvydasDerzinskas/Thingport/commit/1f603241d4abdd3036bd6a2f211499b494a48752))
* **tools:** bookmark tools in the sidebar ([#478](https://github.com/TautvydasDerzinskas/Thingport/issues/478)) ([028245e](https://github.com/TautvydasDerzinskas/Thingport/commit/028245e3411bdbb0b6fbdb26fc608ad514a32da8))
* **tools:** let people help with each other's shared tool entries and lend their models ([#512](https://github.com/TautvydasDerzinskas/Thingport/issues/512)) ([1c213a9](https://github.com/TautvydasDerzinskas/Thingport/commit/1c213a9d00dc96e5e120c530b268160facabeb38))

# [thingport-frontend-v1.8.0](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-frontend-v1.7.0...thingport-frontend-v1.8.0) (2026-11-23)


### Bug Fixes

* accept a category suggestion when that category has a model of the same name ([#431](https://github.com/TautvydasDerzinskas/Thingport/issues/431)) ([430f56d](https://github.com/TautvydasDerzinskas/Thingport/commit/430f56db523df1ccf8951c384b3cdcc3138cd63f))
* download names and zip paths come out right ([#419](https://github.com/TautvydasDerzinskas/Thingport/issues/419)) ([0ca8059](https://github.com/TautvydasDerzinskas/Thingport/commit/0ca8059809f9ee2f68135403e8ded123add70ec7))
* **i18n:** correct MCP and social UI copy ([#392](https://github.com/TautvydasDerzinskas/Thingport/issues/392)) ([37563e4](https://github.com/TautvydasDerzinskas/Thingport/commit/37563e4c57780aa18f30ebcbc4f41e8e08b5f1aa))
* mark the session cookie Secure behind an HTTPS reverse proxy ([#364](https://github.com/TautvydasDerzinskas/Thingport/issues/364)) ([4ec1d87](https://github.com/TautvydasDerzinskas/Thingport/commit/4ec1d871d208f62fb9e8958128e661137d80c092))
* only a missing file counts as missing, and a repair keeps the rest ([#421](https://github.com/TautvydasDerzinskas/Thingport/issues/421)) ([260489f](https://github.com/TautvydasDerzinskas/Thingport/commit/260489f3bf3377a8e0673768a8939dfe51ffed81))
* preview 3MFs whose model isn't named 3D/3dmodel.model ([#361](https://github.com/TautvydasDerzinskas/Thingport/issues/361)) ([7628c53](https://github.com/TautvydasDerzinskas/Thingport/commit/7628c536664b5008e207958322e5bb688a4ceaf9)), closes [#360](https://github.com/TautvydasDerzinskas/Thingport/issues/360)
* refine Studio chat, Filament Shelf swatches, and Notes visibility ([#426](https://github.com/TautvydasDerzinskas/Thingport/issues/426)) ([c72c214](https://github.com/TautvydasDerzinskas/Thingport/commit/c72c214da14a1a7d03331c98cd885ea4be699ed8))
* reverse a sort by clicking its chosen option again ([#401](https://github.com/TautvydasDerzinskas/Thingport/issues/401)) ([61cd974](https://github.com/TautvydasDerzinskas/Thingport/commit/61cd974b13e2e36462954a5974e1650004207da6))
* say when a reverse proxy, not Thingport, answered a request ([#363](https://github.com/TautvydasDerzinskas/Thingport/issues/363)) ([97be1e1](https://github.com/TautvydasDerzinskas/Thingport/commit/97be1e1967bc2bd7740d5128e897343f212a3af6)), closes [#333](https://github.com/TautvydasDerzinskas/Thingport/issues/333) [#333](https://github.com/TautvydasDerzinskas/Thingport/issues/333)
* **studio:** load 3MF build plates on demand ([#400](https://github.com/TautvydasDerzinskas/Thingport/issues/400)) ([2114d0d](https://github.com/TautvydasDerzinskas/Thingport/commit/2114d0d52aa7236bab72a503e9aed62da2243155))


### Features

* a partner's files and the SDK's related files say what each is ([#427](https://github.com/TautvydasDerzinskas/Thingport/issues/427)) ([2771417](https://github.com/TautvydasDerzinskas/Thingport/commit/27714179e90cc3965bc7765f813a4fe9e7bd1fd9))
* add Filament shelf, the household's spools and the filaments each model needs ([#374](https://github.com/TautvydasDerzinskas/Thingport/issues/374)) ([9eb289d](https://github.com/TautvydasDerzinskas/Thingport/commit/9eb289dc5ceb7e4faa1f9f634fad5fbe358771e1)), closes [#366](https://github.com/TautvydasDerzinskas/Thingport/issues/366) [#263](https://github.com/TautvydasDerzinskas/Thingport/issues/263) [#367](https://github.com/TautvydasDerzinskas/Thingport/issues/367) [#341](https://github.com/TautvydasDerzinskas/Thingport/issues/341) [#264](https://github.com/TautvydasDerzinskas/Thingport/issues/264) [#375](https://github.com/TautvydasDerzinskas/Thingport/issues/375)
* add Notes tool for model previews ([#394](https://github.com/TautvydasDerzinskas/Thingport/issues/394)) ([b18e088](https://github.com/TautvydasDerzinskas/Thingport/commit/b18e0886c9ce922b8f948b0921473808bd09eded))
* **i18n:** add German translation ([#389](https://github.com/TautvydasDerzinskas/Thingport/issues/389)) ([94b78b7](https://github.com/TautvydasDerzinskas/Thingport/commit/94b78b78d6844fb0270ef6a44ef186a06b823111))
* lay out the model menu as tiles, and card menus with submenus ([#403](https://github.com/TautvydasDerzinskas/Thingport/issues/403)) ([49f1fb6](https://github.com/TautvydasDerzinskas/Thingport/commit/49f1fb6145762eebca397e4949b16d0645027052))
* model data carries each file's kind and its supporting files ([#425](https://github.com/TautvydasDerzinskas/Thingport/issues/425)) ([2dd6100](https://github.com/TautvydasDerzinskas/Thingport/commit/2dd61007196b9ff44ec9623b74a22c5007fee6bd))
* open a model's supporting files in place ([#430](https://github.com/TautvydasDerzinskas/Thingport/issues/430)) ([d161f79](https://github.com/TautvydasDerzinskas/Thingport/commit/d161f79f61936c681d83c227e3af6cee4033d272))
* see, download and send a model's supporting files ([#428](https://github.com/TautvydasDerzinskas/Thingport/issues/428)) ([53316e2](https://github.com/TautvydasDerzinskas/Thingport/commit/53316e2323095b7582f62ae1ff2fc12908bca084))
* share a print queue, send files to your printer, and run tools from a model's page ([#365](https://github.com/TautvydasDerzinskas/Thingport/issues/365)) ([c5051f7](https://github.com/TautvydasDerzinskas/Thingport/commit/c5051f7ec0aae2a27e43edc752e55649977880f0)), closes [#366](https://github.com/TautvydasDerzinskas/Thingport/issues/366) [#263](https://github.com/TautvydasDerzinskas/Thingport/issues/263) [#367](https://github.com/TautvydasDerzinskas/Thingport/issues/367) [#341](https://github.com/TautvydasDerzinskas/Thingport/issues/341)
* show the first gallery picture on model cards, and pick it in Edit model ([#382](https://github.com/TautvydasDerzinskas/Thingport/issues/382)) ([2534874](https://github.com/TautvydasDerzinskas/Thingport/commit/253487461a8b307c48fb22444fd4f89cd1849d66)), closes [#368](https://github.com/TautvydasDerzinskas/Thingport/issues/368)
* sort models by name and reverse list order ([#393](https://github.com/TautvydasDerzinskas/Thingport/issues/393)) ([ea813ae](https://github.com/TautvydasDerzinskas/Thingport/commit/ea813ae1ff5f4c11fcadae02107a34fc218cb209))
* **studio:** add build plates and printer-aware 3MF workflows ([#395](https://github.com/TautvydasDerzinskas/Thingport/issues/395)) ([9fada10](https://github.com/TautvydasDerzinskas/Thingport/commit/9fada10fcaa0c0af78ed8ac77a75247006e8c1fd)), closes [#396](https://github.com/TautvydasDerzinskas/Thingport/issues/396)
* **studio:** add plate exports and simplify design actions ([#417](https://github.com/TautvydasDerzinskas/Thingport/issues/417)) ([cc54cf5](https://github.com/TautvydasDerzinskas/Thingport/commit/cc54cf566df29a2f7b13ffbcd51ec14bcd03d9de))
* **studio:** print profiles for designs, saved into the 3MF and shown as a model's print profile ([#422](https://github.com/TautvydasDerzinskas/Thingport/issues/422)) ([3ca70fb](https://github.com/TautvydasDerzinskas/Thingport/commit/3ca70fbfc71373872b4cbeb9e496d5300ccdd61f)), closes [#424](https://github.com/TautvydasDerzinskas/Thingport/issues/424)
* **tools:** add the 3D Printing Wiki ([#420](https://github.com/TautvydasDerzinskas/Thingport/issues/420)) ([8e00ed8](https://github.com/TautvydasDerzinskas/Thingport/commit/8e00ed855281604c728bae304160992ec312de07))
* **tools:** allow administrators to disable installed tools ([#413](https://github.com/TautvydasDerzinskas/Thingport/issues/413)) ([90779cc](https://github.com/TautvydasDerzinskas/Thingport/commit/90779cc8e830e27fbfacb2ffcd4c48e6864bd5ed))
* **tools:** queue prints from a model grid or the print queue's own board ([#429](https://github.com/TautvydasDerzinskas/Thingport/issues/429)) ([64ef296](https://github.com/TautvydasDerzinskas/Thingport/commit/64ef296841211915259fc4bd0ed5b391e1548148))

# [thingport-frontend-v1.7.0](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-frontend-v1.6.0...thingport-frontend-v1.7.0) (2026-11-15)


### Bug Fixes

* **i18n:** complete Russian, Ukrainian and Belarusian translations ([#327](https://github.com/TautvydasDerzinskas/Thingport/issues/327)) ([73fe4ed](https://github.com/TautvydasDerzinskas/Thingport/commit/73fe4ed3c3cf81ab1c3160106b426e3522ca6625))
* **nexprint:** take the models some have "C" ids for, and their print profiles ([be26167](https://github.com/TautvydasDerzinskas/Thingport/commit/be2616776ff42cafb6c7651e70c0633b5ce70df6))
* turn rotated parts the right way in the 3D preview and pictures ([#309](https://github.com/TautvydasDerzinskas/Thingport/issues/309)) ([d0ee6b6](https://github.com/TautvydasDerzinskas/Thingport/commit/d0ee6b6fc74f4761d6f838e59b413d1b0d2e2534))


### Features

* achievements, badges on My models for what people do in Thingport ([#324](https://github.com/TautvydasDerzinskas/Thingport/issues/324)) ([310a841](https://github.com/TautvydasDerzinskas/Thingport/commit/310a8416ac5dd57f2692a83718b537174ec30386))
* add QIDI Studio support ([#326](https://github.com/TautvydasDerzinskas/Thingport/issues/326)) ([531ce39](https://github.com/TautvydasDerzinskas/Thingport/commit/531ce3912d4dbe346c76d47dfd2b2f7bfbb1eb13))
* **admin:** migrate from another Thingport or Manyfold instance ([#325](https://github.com/TautvydasDerzinskas/Thingport/issues/325)) ([e00630a](https://github.com/TautvydasDerzinskas/Thingport/commit/e00630ada5c9cbaa68a83653971a14e95af8c9c4)), closes [#331](https://github.com/TautvydasDerzinskas/Thingport/issues/331) [#332](https://github.com/TautvydasDerzinskas/Thingport/issues/332)
* **extension:** open MakerWorld's own puzzle during imports, and carry on once it's solved ([#354](https://github.com/TautvydasDerzinskas/Thingport/issues/354)) ([50448ee](https://github.com/TautvydasDerzinskas/Thingport/commit/50448ee436acb44927106e52fa5feec21150ca08)), closes [#355](https://github.com/TautvydasDerzinskas/Thingport/issues/355)
* find your printers in Creality, Snapmaker, Flashforge and Anycubic accounts, with two small fixes ([#348](https://github.com/TautvydasDerzinskas/Thingport/issues/348)) ([0794dbe](https://github.com/TautvydasDerzinskas/Thingport/commit/0794dbebab06d891323aa5e100298e1c00e68bb6))
* free up space in Administration → Storage, with each model's 3D previews in its folder ([#323](https://github.com/TautvydasDerzinskas/Thingport/issues/323)) ([92ebf97](https://github.com/TautvydasDerzinskas/Thingport/commit/92ebf975f146ded83a6a8f6f0bbaf4d7e4e3f604))
* Grab's Download adapted, made for your slicer and printer, on more sites ([#311](https://github.com/TautvydasDerzinskas/Thingport/issues/311)) ([ad7ac4d](https://github.com/TautvydasDerzinskas/Thingport/commit/ad7ac4dc9f9a79318d7716ad44977f4c1da9833f)), closes [#313](https://github.com/TautvydasDerzinskas/Thingport/issues/313) [#320](https://github.com/TautvydasDerzinskas/Thingport/issues/320)
* **i18n:** add Simplified Chinese translation ([#347](https://github.com/TautvydasDerzinskas/Thingport/issues/347)) ([30b5438](https://github.com/TautvydasDerzinskas/Thingport/commit/30b54383bc74cef833b4d5850290bb36fd0d0a58))
* import eufyMake's print files as print profiles ([#322](https://github.com/TautvydasDerzinskas/Thingport/issues/322)) ([6690fa3](https://github.com/TautvydasDerzinskas/Thingport/commit/6690fa3691bccf728f8aecbc3019eb4be62f45bb))
* import from QIDI Maker, its QIDI Studio print profiles, collections and likes ([#340](https://github.com/TautvydasDerzinskas/Thingport/issues/340)) ([9357f40](https://github.com/TautvydasDerzinskas/Thingport/commit/9357f4068fa2c88753dd411fdf59a4bcfe8bd67e)), closes [#profileId-](https://github.com/TautvydasDerzinskas/Thingport/issues/profileId-)
* import from Snapmaker Space's China site ([#350](https://github.com/TautvydasDerzinskas/Thingport/issues/350)) ([305a911](https://github.com/TautvydasDerzinskas/Thingport/commit/305a9112fac981c8547227ea3bafc97d40fcf0ac))
* import from VoxelShare, with Flash Studio support and its China site ([#343](https://github.com/TautvydasDerzinskas/Thingport/issues/343)) ([3b49cd5](https://github.com/TautvydasDerzinskas/Thingport/commit/3b49cd5eb30623d392d73389c623be1bef32a627)), closes [#profileId-](https://github.com/TautvydasDerzinskas/Thingport/issues/profileId-) [#344](https://github.com/TautvydasDerzinskas/Thingport/issues/344) [#345](https://github.com/TautvydasDerzinskas/Thingport/issues/345) [#347](https://github.com/TautvydasDerzinskas/Thingport/issues/347)
* keep the folders a model's files came in ([#301](https://github.com/TautvydasDerzinskas/Thingport/issues/301)) ([cc88a34](https://github.com/TautvydasDerzinskas/Thingport/commit/cc88a340233a441bb745b91ee0432ac5bd48730b))
* let one collection sync with several provider collections, each with its own settings ([#302](https://github.com/TautvydasDerzinskas/Thingport/issues/302)) ([5bd6db8](https://github.com/TautvydasDerzinskas/Thingport/commit/5bd6db89c14712e82a0c612a928e1048b28c5c4b)), closes [#70](https://github.com/TautvydasDerzinskas/Thingport/issues/70)
* **migrate:** walk through making an old instance's dump and storage copy ([#351](https://github.com/TautvydasDerzinskas/Thingport/issues/351)) ([dbf4031](https://github.com/TautvydasDerzinskas/Thingport/commit/dbf40313905927614d9fc63d8704181c276766a7))
* put an Open button on the toast after a tool saves a model ([#299](https://github.com/TautvydasDerzinskas/Thingport/issues/299)) ([be3455c](https://github.com/TautvydasDerzinskas/Thingport/commit/be3455c87d17d2db62448fbce99235306938b5fd))
* tell people when a newer Thingport Bridge is out, and make updating it safe on macOS ([#300](https://github.com/TautvydasDerzinskas/Thingport/issues/300)) ([9dd36de](https://github.com/TautvydasDerzinskas/Thingport/commit/9dd36de9d1260840c8f3d15707986536a7f51119))

# [thingport-frontend-v1.6.0](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-frontend-v1.5.0...thingport-frontend-v1.6.0) (2026-11-10)


### Bug Fixes

* act on the five review comments [#271](https://github.com/TautvydasDerzinskas/Thingport/issues/271) resolved without a change ([#272](https://github.com/TautvydasDerzinskas/Thingport/issues/272)) ([edd5e45](https://github.com/TautvydasDerzinskas/Thingport/commit/edd5e45d310f0130224d4e3339331ecbdd9d9151)), closes [#anchor](https://github.com/TautvydasDerzinskas/Thingport/issues/anchor)
* let connected instances turn on when nothing reaches the Public URL, connecting through links ([#270](https://github.com/TautvydasDerzinskas/Thingport/issues/270)) ([223772f](https://github.com/TautvydasDerzinskas/Thingport/commit/223772f4b473d1bb08690aa40704b558c2274aa5))
* offer Creality Print Bridge fallback for HTTPS model imports ([#287](https://github.com/TautvydasDerzinskas/Thingport/issues/287)) ([b1b6a8e](https://github.com/TautvydasDerzinskas/Thingport/commit/b1b6a8e1a625ba0942ffafae9271e0ee6a746e55))
* open each page at the top, and shorten the README with picture links ([#271](https://github.com/TautvydasDerzinskas/Thingport/issues/271)) ([1c8ef04](https://github.com/TautvydasDerzinskas/Thingport/commit/1c8ef0467c2fa9dfde3b372e79897d969479f683))
* stop the licence popover scrolling, as its hidden screen-reader words filled the whole popover ([#295](https://github.com/TautvydasDerzinskas/Thingport/issues/295)) ([4458e5a](https://github.com/TautvydasDerzinskas/Thingport/commit/4458e5a146ff7501dd149e472bca2b0ff0ba5cb6))


### Features

* add Russian, Ukrainian and Belarusian translations ([#280](https://github.com/TautvydasDerzinskas/Thingport/issues/280)) ([1f6d151](https://github.com/TautvydasDerzinskas/Thingport/commit/1f6d151a89cd28f61a4d11547111391ab3728cea))
* connected instances, so partners' people and models show on Explore and can be copied ([#257](https://github.com/TautvydasDerzinskas/Thingport/issues/257)) ([ce51428](https://github.com/TautvydasDerzinskas/Thingport/commit/ce51428116b18c24e81afcca35164d554a8eccd2))
* delete a user's models from the Users page, and drop Administration → Triggers ([#250](https://github.com/TautvydasDerzinskas/Thingport/issues/250)) ([b82ff70](https://github.com/TautvydasDerzinskas/Thingport/commit/b82ff702e3f30afcf0452e8a60c69a33ab0e1ca6))
* import from 3DExport, its free and bought models, and your own or anyone's collections ([#291](https://github.com/TautvydasDerzinskas/Thingport/issues/291)) ([67ce520](https://github.com/TautvydasDerzinskas/Thingport/commit/67ce5209bfa475a2572816aeed043eb9982acc7c))
* import from Fab365, its free and owned models, and your favourites ([#288](https://github.com/TautvydasDerzinskas/Thingport/issues/288)) ([1cc138f](https://github.com/TautvydasDerzinskas/Thingport/commit/1cc138f06b9ca82f1d1daa772f8e6b9b5ffbe3a6))
* import from PIXUP, its free and bought models, and anyone's wishlists and collections ([#284](https://github.com/TautvydasDerzinskas/Thingport/issues/284)) ([ee96edf](https://github.com/TautvydasDerzinskas/Thingport/commit/ee96edf95b13e1523346f920a05b53b4b1ae58be))
* keep each model's licence, filter by what it allows, and write LICENSE.txt beside its files ([#286](https://github.com/TautvydasDerzinskas/Thingport/issues/286)) ([f12074a](https://github.com/TautvydasDerzinskas/Thingport/commit/f12074ae04ea54acd452f67cadf42e32639908ad)), closes [#285](https://github.com/TautvydasDerzinskas/Thingport/issues/285)
* move the social switches to their own Administration → Social page ([#252](https://github.com/TautvydasDerzinskas/Thingport/issues/252)) ([c10abda](https://github.com/TautvydasDerzinskas/Thingport/commit/c10abda9580a33038cefe8adcc225f88a56988c0))
* open earlier releases' notes from What's new, and go back to the latest ([#274](https://github.com/TautvydasDerzinskas/Thingport/issues/274)) ([8f53587](https://github.com/TautvydasDerzinskas/Thingport/commit/8f535874b0cc11face072b79161a2e926a380088))
* profiles with avatars, covers, links and public models on Explore ([#251](https://github.com/TautvydasDerzinskas/Thingport/issues/251)) ([5fe0d7d](https://github.com/TautvydasDerzinskas/Thingport/commit/5fe0d7d7ca5020a322120ecb989c9758caf8750a))
* share a collection with the people you pick, beside private and public ([#281](https://github.com/TautvydasDerzinskas/Thingport/issues/281)) ([c0ced05](https://github.com/TautvydasDerzinskas/Thingport/commit/c0ced05c8e9f5ef5090b25e7e49b5f322b306148)), closes [#282](https://github.com/TautvydasDerzinskas/Thingport/issues/282)
* show Administration → Providers as cards, with sort, filters and bulk on/off ([#249](https://github.com/TautvydasDerzinskas/Thingport/issues/249)) ([34f3b6a](https://github.com/TautvydasDerzinskas/Thingport/commit/34f3b6ae4e5b5552dba9433a013ba35f459e0456))
* show print profiles on the model page, with their times, filament and plates ([#277](https://github.com/TautvydasDerzinskas/Thingport/issues/277)) ([7641678](https://github.com/TautvydasDerzinskas/Thingport/commit/7641678d880d1978f2819bdf9891ae023f2c61b3))
* **web:** a landing page built around the demo video, and "Thingport instance" wherever a server is meant ([#276](https://github.com/TautvydasDerzinskas/Thingport/issues/276)) ([104cfe6](https://github.com/TautvydasDerzinskas/Thingport/commit/104cfe6f74ffc65bb8ab0dbbdd69bc9072ae464f))

# [thingport-frontend-v1.5.0](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-frontend-v1.4.0...thingport-frontend-v1.5.0) (2026-11-05)


### Bug Fixes

* guard provider credentials and remote imports ([#151](https://github.com/TautvydasDerzinskas/Thingport/issues/151)) ([6b12b97](https://github.com/TautvydasDerzinskas/Thingport/commit/6b12b9727a60a1a86b1a6cb8ecee267367f0d97f))
* import bought Cults3D models, and offer them in Grab ([#236](https://github.com/TautvydasDerzinskas/Thingport/issues/236)) ([c1c30cb](https://github.com/TautvydasDerzinskas/Thingport/commit/c1c30cb9b733bce4dbdd12d39a5d5082aa397f16)), closes [#232](https://github.com/TautvydasDerzinskas/Thingport/issues/232)
* import your own Meshy posts on a free plan, and say which Meshy models a plan can't download ([#245](https://github.com/TautvydasDerzinskas/Thingport/issues/245)) ([e1933d0](https://github.com/TautvydasDerzinskas/Thingport/commit/e1933d0e8c83be0ebe752f67144188ab33c5d580))
* only trust a link preview fetched for the current link ([f88ba70](https://github.com/TautvydasDerzinskas/Thingport/commit/f88ba70197599f9aedef4e9d2a1d97e8f84d479c))


### Features

* a persistent import queue, with its own modal and top-bar indicator ([#218](https://github.com/TautvydasDerzinskas/Thingport/issues/218)) ([6392e77](https://github.com/TautvydasDerzinskas/Thingport/commit/6392e773edd49e966fa5f015a39840aeec568ed8)), closes [#169](https://github.com/TautvydasDerzinskas/Thingport/issues/169)
* add chats to social features, with direct messages and rooms ([#238](https://github.com/TautvydasDerzinskas/Thingport/issues/238)) ([e714fe2](https://github.com/TautvydasDerzinskas/Thingport/commit/e714fe206d74819c198a3129b184293ae27c2f15))
* add Claude as an AI, through Anthropic's own API ([#233](https://github.com/TautvydasDerzinskas/Thingport/issues/233)) ([2d73475](https://github.com/TautvydasDerzinskas/Thingport/commit/2d73475d9701ac6acae819881306692991338887))
* add Studio, a CAD page an AI can drive ([#235](https://github.com/TautvydasDerzinskas/Thingport/issues/235)) ([9dab716](https://github.com/TautvydasDerzinskas/Thingport/commit/9dab71656e691cc499c0ab958e270f4bbe7cc2f0))
* **frontend:** a collections chip on the model page, and creating a collection where you pick one ([#211](https://github.com/TautvydasDerzinskas/Thingport/issues/211)) ([6e7a601](https://github.com/TautvydasDerzinskas/Thingport/commit/6e7a60137cd2ffa2ef36351f54c70b07ef43dd09))
* **frontend:** a compact top bar with two-tone icons ([#215](https://github.com/TautvydasDerzinskas/Thingport/issues/215)) ([2fd8f19](https://github.com/TautvydasDerzinskas/Thingport/commit/2fd8f19dadbe2860671d6abc2ece112c417c8523))
* **frontend:** filter tags by model count and collections by type ([#227](https://github.com/TautvydasDerzinskas/Thingport/issues/227)) ([4530b42](https://github.com/TautvydasDerzinskas/Thingport/commit/4530b42e48a4ca7e71e7708344a9c9770b69b757))
* **frontend:** show the unread count on the tab's icon and title ([#220](https://github.com/TautvydasDerzinskas/Thingport/issues/220)) ([6f87dc1](https://github.com/TautvydasDerzinskas/Thingport/commit/6f87dc173974009a95ecf8832a09e4dd468523ec))
* import from Meshy, its community models and your own AI generations ([#240](https://github.com/TautvydasDerzinskas/Thingport/issues/240)) ([c7aaf4d](https://github.com/TautvydasDerzinskas/Thingport/commit/c7aaf4d4b1e281f433f3edc303678f12891d754c))
* import glTF models, packing a .gltf and its files into one .glb ([#212](https://github.com/TautvydasDerzinskas/Thingport/issues/212)) ([46744b7](https://github.com/TautvydasDerzinskas/Thingport/commit/46744b7a4ab8fc5cfe08ef5605a2a59d04edc444))
* link a model with no source to its page on a provider ([b2be095](https://github.com/TautvydasDerzinskas/Thingport/commit/b2be095880fe046e52d8546516a1fb587ee2ddbd))
* merge uploaded models into one, and assign a category to several at once ([#228](https://github.com/TautvydasDerzinskas/Thingport/issues/228)) ([b4f1b6a](https://github.com/TautvydasDerzinskas/Thingport/commit/b4f1b6a6f6e992edb02c5bf112666f39caba5c36))
* share collections between users, with an Explore page ([#237](https://github.com/TautvydasDerzinskas/Thingport/issues/237)) ([25d4d0d](https://github.com/TautvydasDerzinskas/Thingport/commit/25d4d0dee5cab07253616a7561ee87bce347c29b))
* turn Studio on for every instance, without STUDIO_ENABLED ([#243](https://github.com/TautvydasDerzinskas/Thingport/issues/243)) ([f7a3f73](https://github.com/TautvydasDerzinskas/Thingport/commit/f7a3f73e760286580ead0b92150650adc302e61e))
* **widgets:** offer community widgets from the checkout when run from one ([#226](https://github.com/TautvydasDerzinskas/Thingport/issues/226)) ([db10b26](https://github.com/TautvydasDerzinskas/Thingport/commit/db10b260ad2376f20ad54f89d17716dae2dbe78d))

# [thingport-frontend-v1.4.0](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-frontend-v1.3.1...thingport-frontend-v1.4.0) (2026-10-30)


### Bug Fixes

* **frontend:** adapt navigation and model filters to mobile screens ([#175](https://github.com/TautvydasDerzinskas/Thingport/issues/175)) ([15f7479](https://github.com/TautvydasDerzinskas/Thingport/commit/15f74791622055f4796a71e8c48ba8005fc28f50))
* plain-HTTP instances ([#199](https://github.com/TautvydasDerzinskas/Thingport/issues/199)), MakerWorld scripts through an older Grab, and the page header ([#201](https://github.com/TautvydasDerzinskas/Thingport/issues/201)) ([b059936](https://github.com/TautvydasDerzinskas/Thingport/commit/b059936aa13d73f200d68d7727ba7984d9123879)), closes [#175](https://github.com/TautvydasDerzinskas/Thingport/issues/175)
* pre-release fixes for Grab, model colours and the regression pack ([#194](https://github.com/TautvydasDerzinskas/Thingport/issues/194)) ([0c8a532](https://github.com/TautvydasDerzinskas/Thingport/commit/0c8a53270c788907fdda706aba7b700f5f7acf5c))
* save an included file under the name it's found by ([#207](https://github.com/TautvydasDerzinskas/Thingport/issues/207)) ([316667a](https://github.com/TautvydasDerzinskas/Thingport/commit/316667a92935374faeab58f7c6ac81ed3be44548))
* the mobile menu after resizing, and the regression pack green again ([#203](https://github.com/TautvydasDerzinskas/Thingport/issues/203)) ([3159af9](https://github.com/TautvydasDerzinskas/Thingport/commit/3159af9889d2676b696d61e9fa959c5f5bdefa06))


### Features

* a model's own colours reach the slicer and its first picture ([#191](https://github.com/TautvydasDerzinskas/Thingport/issues/191)) ([0e1971f](https://github.com/TautvydasDerzinskas/Thingport/commit/0e1971fd0d0b12e612e83924670cce7d8f77cda5)), closes [#RRGGBBAA](https://github.com/TautvydasDerzinskas/Thingport/issues/RRGGBBAA)
* a script's other .scad files in the customizer, and naming what's missing ([#206](https://github.com/TautvydasDerzinskas/Thingport/issues/206)) ([9b0d677](https://github.com/TautvydasDerzinskas/Thingport/commit/9b0d677b6e0bb2cac72b9a5f8d394b4bb4de1b56))
* add CGTrader as new provider in Thingport ([#195](https://github.com/TautvydasDerzinskas/Thingport/issues/195)) ([7ca0a86](https://github.com/TautvydasDerzinskas/Thingport/commit/7ca0a866dc5bf9d5f8febaf9608831e493859b94))
* add generative scad scripts/models support + multicolors! ([0df9743](https://github.com/TautvydasDerzinskas/Thingport/commit/0df9743402807e95137c1f8d53ee26da93e2b3e2)), closes [#808080](https://github.com/TautvydasDerzinskas/Thingport/issues/808080)
* choose the sites the models list shows, behind its filter button ([#188](https://github.com/TautvydasDerzinskas/Thingport/issues/188)) ([d48c3c5](https://github.com/TautvydasDerzinskas/Thingport/commit/d48c3c582d78ad86aca308250310887643b26ebb))
* every MakerWorld parameter in the customizer, with colour, font and file pickers ([#205](https://github.com/TautvydasDerzinskas/Thingport/issues/205)) ([aa327c1](https://github.com/TautvydasDerzinskas/Thingport/commit/aa327c10e2390b22a1e4f044871e232583c07d81))
* find the models whose files are gone, and offer to fetch or delete them ([#190](https://github.com/TautvydasDerzinskas/Thingport/issues/190)) ([696c5fc](https://github.com/TautvydasDerzinskas/Thingport/commit/696c5fcfde2b4e4f85b1b72f52e6bcc0ef3b75b6))
* **frontend:** the filter button on every list of models ([#200](https://github.com/TautvydasDerzinskas/Thingport/issues/200)) ([3ddc289](https://github.com/TautvydasDerzinskas/Thingport/commit/3ddc2896b689446322d123d36bb67de84c7e1889))
* Grab's popup in two columns with the site you're on, and a reworked import panel ([#187](https://github.com/TautvydasDerzinskas/Thingport/issues/187)) ([bed3678](https://github.com/TautvydasDerzinskas/Thingport/commit/bed36783be45529a1ff21434fbea11cf2e795942))
* import from GrabCAD, its free CAD models and anyone's likes ([#196](https://github.com/TautvydasDerzinskas/Thingport/issues/196)) ([f6b45ea](https://github.com/TautvydasDerzinskas/Thingport/commit/f6b45ea112434b6b27e065947b56f85cbffd92fe))
* import from Makerables, its projects and the ones you saved  ([#186](https://github.com/TautvydasDerzinskas/Thingport/issues/186)) ([8dce70f](https://github.com/TautvydasDerzinskas/Thingport/commit/8dce70f2108a086545d079e6ca281fde92a891b5))
* import from OwlCAD, with Grab exporting its CAD projects ([#182](https://github.com/TautvydasDerzinskas/Thingport/issues/182)) ([50f40ba](https://github.com/TautvydasDerzinskas/Thingport/commit/50f40ba09d7a747fc22bbb0680c7b0b8b0733de6))
* import from Toymakr3D, its models and your liked products ([#185](https://github.com/TautvydasDerzinskas/Thingport/issues/185)) ([07808a9](https://github.com/TautvydasDerzinskas/Thingport/commit/07808a9d2ff482bc6c6ad48bfa4c25731ff590ec))
* scad processes in web worker instead of main thread + multiboard planner improvements ([aa0b559](https://github.com/TautvydasDerzinskas/Thingport/commit/aa0b5597799037a265b8cda607b4ef92975b4244))
* **tools:** tools, installed from the repository or made by users ([#178](https://github.com/TautvydasDerzinskas/Thingport/issues/178)) ([350216c](https://github.com/TautvydasDerzinskas/Thingport/commit/350216ca55d60d28e880433b91c3e089a393fd0c))
* update a tool from its tile, without opening it first ([#192](https://github.com/TautvydasDerzinskas/Thingport/issues/192)) ([b304675](https://github.com/TautvydasDerzinskas/Thingport/commit/b30467547b9f0db4ec3c6d9ebb9d92f8774d2d3d))
* **web:** the site redone, docs on Starlight ([#202](https://github.com/TautvydasDerzinskas/Thingport/issues/202)) ([4fec2dd](https://github.com/TautvydasDerzinskas/Thingport/commit/4fec2dd50874abce517370413e20602fb8ece0ca))

# [thingport-frontend-v1.3.1](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-frontend-v1.3.0...thingport-frontend-v1.3.1) (2026-10-25)


### Bug Fixes

* **extension,backend:** use eufyMake's sign-in now the site base64s mk-userinfo ([#170](https://github.com/TautvydasDerzinskas/Thingport/issues/170)) ([d8d095c](https://github.com/TautvydasDerzinskas/Thingport/commit/d8d095c3b32427f7268e2b7e6ac3b4d5cbefdb9f))

# [thingport-frontend-v1.3.0](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-frontend-v1.2.0...thingport-frontend-v1.3.0) (2026-10-25)


### Bug Fixes

* community widgets from develop on the dev image, no duplicate weather panel ([#138](https://github.com/TautvydasDerzinskas/Thingport/issues/138)) ([6b9a478](https://github.com/TautvydasDerzinskas/Thingport/commit/6b9a478035efd2874d6808eaac632df7e37c2b32))
* keep long file names without spaces from widening the model page's side panel ([#136](https://github.com/TautvydasDerzinskas/Thingport/issues/136)) ([1446304](https://github.com/TautvydasDerzinskas/Thingport/commit/144630404cda7a2be88285102e60b30e6cc54c98))
* link the Download page's Bridge buttons to bridge-latest ([#158](https://github.com/TautvydasDerzinskas/Thingport/issues/158)) ([6a36b3d](https://github.com/TautvydasDerzinskas/Thingport/commit/6a36b3d20ee09752388e5f2806dab91cde5b6ed9)), closes [#155](https://github.com/TautvydasDerzinskas/Thingport/issues/155)
* match provider hosts on a dot boundary, so look-alike domains never get a user's cookie ([#150](https://github.com/TautvydasDerzinskas/Thingport/issues/150)) ([e67924e](https://github.com/TautvydasDerzinskas/Thingport/commit/e67924ee8c18493182c5e149e5306a1e6c8269f4))
* open files in OrcaSlicer without the session token in their name ([#134](https://github.com/TautvydasDerzinskas/Thingport/issues/134)) ([5d53af3](https://github.com/TautvydasDerzinskas/Thingport/commit/5d53af3c60ce4e3e87b6dc29a9088956d62e9d27))


### Features

* add the Pinshape provider  ([#164](https://github.com/TautvydasDerzinskas/Thingport/issues/164)) ([7cd0bca](https://github.com/TautvydasDerzinskas/Thingport/commit/7cd0bca062de072c41c7dc46f916c0b9f7036af4))
* added bulk management for tags and improved bulk removal for collections ([8eea308](https://github.com/TautvydasDerzinskas/Thingport/commit/8eea30871ad33946796c0710034be1b397aeb459))
* dashboard remade (v3) + custom dashboard widget system ([#131](https://github.com/TautvydasDerzinskas/Thingport/issues/131)) ([0dfdae5](https://github.com/TautvydasDerzinskas/Thingport/commit/0dfdae545f946d65c6141363ea9303801752ad28))
* **dashboard:** add widget creation with AI scene ([#165](https://github.com/TautvydasDerzinskas/Thingport/issues/165)) ([931a90c](https://github.com/TautvydasDerzinskas/Thingport/commit/931a90c2448a7eb312dbc38739401eb25f264e70))
* go back over stored files when file reuse is turned on ([#143](https://github.com/TautvydasDerzinskas/Thingport/issues/143)) ([76130fa](https://github.com/TautvydasDerzinskas/Thingport/commit/76130fafb7e32c269bc9451c12c258408c15ecfb))
* keep browsers signed in ([#137](https://github.com/TautvydasDerzinskas/Thingport/issues/137)) ([6d13036](https://github.com/TautvydasDerzinskas/Thingport/commit/6d13036b83bb63e6aa1a6ede5fd49c7081368130))
* **mcp:** edit_model and tools to change a model's pictures, files and category ([#163](https://github.com/TautvydasDerzinskas/Thingport/issues/163)) ([c4abb24](https://github.com/TautvydasDerzinskas/Thingport/commit/c4abb24800efb2ea1af6e7e95c60b04eae18da8f))
* **mcp:** upload_model, list_model_files and get_model_file tools ([#162](https://github.com/TautvydasDerzinskas/Thingport/issues/162)) ([3464316](https://github.com/TautvydasDerzinskas/Thingport/commit/34643164644906077fc6c56212acc80d1baa0c05)), closes [#154](https://github.com/TautvydasDerzinskas/Thingport/issues/154)
* open models in any installed slicer and download from the same menu ([#133](https://github.com/TautvydasDerzinskas/Thingport/issues/133)) ([f2e71f6](https://github.com/TautvydasDerzinskas/Thingport/commit/f2e71f63c5353d639eafa3c2d2654d7e390a90c2))
* search opens over the page from a top bar button, with ⌘K actions per result ([#139](https://github.com/TautvydasDerzinskas/Thingport/issues/139)) ([ce42a44](https://github.com/TautvydasDerzinskas/Thingport/commit/ce42a44300581e0f368a01dc12b9b9048324e581))
* share identical model files between users via copy-on-write clones ([#132](https://github.com/TautvydasDerzinskas/Thingport/issues/132)) ([bc31127](https://github.com/TautvydasDerzinskas/Thingport/commit/bc31127f9dc7edb648dddcd5053a216e011625bc)), closes [#130](https://github.com/TautvydasDerzinskas/Thingport/issues/130)
* share identical supporting files and images between users ([#142](https://github.com/TautvydasDerzinskas/Thingport/issues/142)) ([e7df2f9](https://github.com/TautvydasDerzinskas/Thingport/commit/e7df2f9307403160590873566b5a799b72c816b0))

# [thingport-frontend-v1.2.0](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-frontend-v1.1.0...thingport-frontend-v1.2.0) (2026-10-21)


### Bug Fixes

* address card preview review comments ([678c480](https://github.com/TautvydasDerzinskas/Thingport/commit/678c4802d74c16aee75f3f62ebee51cebd8f7037))
* announce each version once, and don't flash old notes on reopen ([58eb011](https://github.com/TautvydasDerzinskas/Thingport/commit/58eb01179346dd12d78ae8a23e4c27e3e255e681))
* count suffixed renames, roll back failed theme saves, keep reset dialog open on error ([1a44b87](https://github.com/TautvydasDerzinskas/Thingport/commit/1a44b87cdc875fa92d23976eff44e48bb5dc727b))
* guard tag rewrites against concurrent edits, pluralise merge count, fix lt wording ([ef14f54](https://github.com/TautvydasDerzinskas/Thingport/commit/ef14f54221160dc416b8553f36aaab59d2dd7d47))
* harden mesh check against bad indices and tidy review follow-ups ([8b4653e](https://github.com/TautvydasDerzinskas/Thingport/commit/8b4653e415588b6cda7cae434052e4703f3abf7a))
* **i18n:** add missing Spanish and French strings ([c1aa6e6](https://github.com/TautvydasDerzinskas/Thingport/commit/c1aa6e623769fcac2c707878b61030257bf3d4b9))
* **i18n:** format translation files with prettier ([11b2bd7](https://github.com/TautvydasDerzinskas/Thingport/commit/11b2bd7b5bb7ec5ec69b6374ca0acda8f0eaecce))
* **i18n:** pluralise the selection count and fix French wording ([81bc40a](https://github.com/TautvydasDerzinskas/Thingport/commit/81bc40ab70cfdea5b677ada8b3a98fca0c0ad977))
* ignore stale card preview saves and render checks ([e76666e](https://github.com/TautvydasDerzinskas/Thingport/commit/e76666e291ec266ae96d1eb1954069e71282a6f7))
* keep accent per account and readable in light mode ([14126de](https://github.com/TautvydasDerzinskas/Thingport/commit/14126dee8c999919b4981476b7cba1601e771ce0))
* keep skipped releases with curated notes, and show a failed copy ([60ee06b](https://github.com/TautvydasDerzinskas/Thingport/commit/60ee06ba438e266f545972870fc6c959b29cf05f))
* **mcp:** rank list_tags by use and let it narrow, instead of every tag at once ([04e9719](https://github.com/TautvydasDerzinskas/Thingport/commit/04e97197d7ede73743c6692ad1317e437dfaa69b))
* order theme saves, reset hover slideshow per account, address review ([6dac555](https://github.com/TautvydasDerzinskas/Thingport/commit/6dac5555e770beeba5833084558b505c059e2a7d))
* reset model render state when its url changes ([5dc3086](https://github.com/TautvydasDerzinskas/Thingport/commit/5dc3086e77b59654f3b659ade25f2ebf974c2000))
* retry a dashboard row's render when its url changes ([401cc38](https://github.com/TautvydasDerzinskas/Thingport/commit/401cc38461a9650b430998cf02aea4a11fdc34f7))
* roll a failed theme save back to the last saved theme ([d5cd155](https://github.com/TautvydasDerzinskas/Thingport/commit/d5cd155794553f88b6b132fd446a0d6c95d68252))


### Features

* add render colour, graphite accent and hover slideshow toggle ([926c5d3](https://github.com/TautvydasDerzinskas/Thingport/commit/926c5d345b9e52479cf083230fa9bc7839b97ca6))
* admin MCP access, token permissions dialog, and review fixes ([dec1b0d](https://github.com/TautvydasDerzinskas/Thingport/commit/dec1b0dbe3f8566a77bc981017ed29a0bbbc3703))
* check models for print problems when they are opened ([f913710](https://github.com/TautvydasDerzinskas/Thingport/commit/f913710cc4d1ad045b818b7fbff4d0a2cdeab9c3))
* **frontend:** choose an API token's MCP tools on the profile ([ccb5883](https://github.com/TautvydasDerzinskas/Thingport/commit/ccb588361eab37692185a9b7cd56cbe2148c1dfe))
* **frontend:** offer the MCP tools that change the library, with a confirm ([699fa8a](https://github.com/TautvydasDerzinskas/Thingport/commit/699fa8a1c5323ff40bcbe6c45449894889b84cea))
* **i18n:** add Spanish and French translation files ([205a4cf](https://github.com/TautvydasDerzinskas/Thingport/commit/205a4cf7f1813dc7638d1e970c89dc272adcda1b))
* keep a model's pictures and supporting files beside its model files ([0d505b7](https://github.com/TautvydasDerzinskas/Thingport/commit/0d505b716a4cc496db0b3e5edcbf138bf5594da7))
* let users choose what their API token can read over the REST API ([88949d9](https://github.com/TautvydasDerzinskas/Thingport/commit/88949d9d8c8ab5ec575429d9bd6a8a4816acfaac))
* let users pick an accent color ([d26f730](https://github.com/TautvydasDerzinskas/Thingport/commit/d26f730bee0ec65597c68f97c0b05f327e673653))
* open What's new from the Update Checker instead of the user menu ([508c224](https://github.com/TautvydasDerzinskas/Thingport/commit/508c224e25b7e8c45ec3d2b756f03bb799688732))
* reset appearance settings to their defaults ([3c3d19a](https://github.com/TautvydasDerzinskas/Thingport/commit/3c3d19a3b71765596f32940470ae34475fcf693b))
* reset categories to the starter tree, previewing what changes ([f8424dc](https://github.com/TautvydasDerzinskas/Thingport/commit/f8424dcb2306c0bf2c3f4c4aa15f596594020ae6))
* show how to connect AI assistants over MCP ([cc5aa03](https://github.com/TautvydasDerzinskas/Thingport/commit/cc5aa030cc4a5f2b4b2a2cc764da2e34492eb46e))
* show provider logos and names in the dashboard's top providers ([4e3699e](https://github.com/TautvydasDerzinskas/Thingport/commit/4e3699ed45b106101c865ae825bd7f4ad03c67a5))
* show what's new after an update ([aebc0ac](https://github.com/TautvydasDerzinskas/Thingport/commit/aebc0ac97eddc75dfbb666a22efd6407070f810b))
* sort, bulk actions and merge for collections and tags ([a0dbba8](https://github.com/TautvydasDerzinskas/Thingport/commit/a0dbba80587d771eb37950c195e61f77b3a83c74))
* tint generated model renders with the accent ([908ae80](https://github.com/TautvydasDerzinskas/Thingport/commit/908ae80b5b6db48c645ab2be44b6e0a102447e0e))

# [thingport-frontend-v1.1.0](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-frontend-v1.0.1...thingport-frontend-v1.1.0) (2026-10-20)


### Bug Fixes

* allow preview image uploads on plain HTTP origins ([6e569a9](https://github.com/TautvydasDerzinskas/Thingport/commit/6e569a9e828ed854aa71da28fb6fd84ccf2c3b81))
* fetch every day the widest heatmap card can show ([c8b9fa7](https://github.com/TautvydasDerzinskas/Thingport/commit/c8b9fa753fe37c2e222a98bce720e57a864f578e))
* handle malformed tokens, add refresh concurrency control, and improve list URL validation ([44f4bf2](https://github.com/TautvydasDerzinskas/Thingport/commit/44f4bf26354675ce41ee0c7e2684d3fe9384e70f))
* **i18n:** count plural forms only large round numbers use ([993c75c](https://github.com/TautvydasDerzinskas/Thingport/commit/993c75c82888d97a572e842b28b00b20d4a148d3))
* **i18n:** require each locale's plural forms in i18n:check ([9630051](https://github.com/TautvydasDerzinskas/Thingport/commit/96300510b4dc8865fc74b6ea934a9bb484bd4956))
* split bulk requests over 500, cancel on confirm dismissal, passive badge in select mode ([43463d0](https://github.com/TautvydasDerzinskas/Thingport/commit/43463d0268c29b1767ed22eeb619d1a5466aa9bd))


### Features

* add an About view for each provider ([e76fbf3](https://github.com/TautvydasDerzinskas/Thingport/commit/e76fbf3b5851a18e984fca722a3bb6865d5076ec))
* add bookmarklet import ([8f3fc3d](https://github.com/TautvydasDerzinskas/Thingport/commit/8f3fc3d6e65b1bdbd67c1d14bc04195067e8f27e))
* add coming soon providers ([b782407](https://github.com/TautvydasDerzinskas/Thingport/commit/b782407425986f6d0eeae62c1df59c3e7286afef))
* add Cults3D provider ([930b9b4](https://github.com/TautvydasDerzinskas/Thingport/commit/930b9b48dba5c2375d4fccf2e59ced2965e87711))
* add MyMiniFactory as a provider ([a7a9190](https://github.com/TautvydasDerzinskas/Thingport/commit/a7a91902a0f43d47741e8cb52c1ec294f143fadb))
* add Thangs provider ([2591714](https://github.com/TautvydasDerzinskas/Thingport/commit/2591714c0cd44b086c0cb3c94d11e99c8262fe81))
* enable Creality Cloud provider ([772b1ac](https://github.com/TautvydasDerzinskas/Thingport/commit/772b1acfef609796015b51db186012e717124bc5))
* enable NextPrint provider ([4037151](https://github.com/TautvydasDerzinskas/Thingport/commit/4037151e4aaa6a744469b52ef60f999b343e085a))
* **i18n:** add a language by dropping in its locale file ([10451a9](https://github.com/TautvydasDerzinskas/Thingport/commit/10451a9f113db75661b51a8d1e673048e07a8dc2))
* multi-select models in grids with bulk actions ([fe5dbec](https://github.com/TautvydasDerzinskas/Thingport/commit/fe5dbecdc5a76ab43eec39a5dd432626a9eaf2f6)), closes [#91](https://github.com/TautvydasDerzinskas/Thingport/issues/91)
* pick mapped provider categories by name ([87db3f0](https://github.com/TautvydasDerzinskas/Thingport/commit/87db3f0ff0346a2811ea4b4659056e9e5928df22))
* preview dashboard panels as tiles and add an activity heatmap panel ([c65e712](https://github.com/TautvydasDerzinskas/Thingport/commit/c65e712a31c30c0c0621c440a50a4e3f256dfb42))
* prioritize Thingport Grab in import guidance ([f7dda0a](https://github.com/TautvydasDerzinskas/Thingport/commit/f7dda0a21120854ef5a4a8343dbd38bb34cd47ec))
* **providers:** enable MakerOnline provider ([5bf3457](https://github.com/TautvydasDerzinskas/Thingport/commit/5bf3457e8c5a5448c97f12fb0ac9101137884dca))
* **providers:** enable Snapmaker Space provider ([ac5bf25](https://github.com/TautvydasDerzinskas/Thingport/commit/ac5bf253c7c3a09abd0ce90e8c24539004f0f879))
* replace the AI Thinking toggle with a per-connection reasoning effort ([b30b0ce](https://github.com/TautvydasDerzinskas/Thingport/commit/b30b0cefd82691d391a9144d40efbd178ffbb331))
* show collection descriptions in the category banner style ([27c42fe](https://github.com/TautvydasDerzinskas/Thingport/commit/27c42fe790e3433df7b16f55647d4f6e60b4112e))
* show model sources as provider badges ([0aff9e9](https://github.com/TautvydasDerzinskas/Thingport/commit/0aff9e9a9e1ecb943fb402f93e4236d857f9f658))

# [thingport-frontend-v1.0.1](https://github.com/TautvydasDerzinskas/Thingport/compare/thingport-frontend-v1.0.0...thingport-frontend-v1.0.1) (2026-10-17)


### Bug Fixes

* make import bar follow same rules as other long wait bars ([8754ab6](https://github.com/TautvydasDerzinskas/Thingport/commit/8754ab6b15ba5f51437f7a5f4713efad8efcf17f))
* rename Thingiverse Access Token to App Token to match what it provides ([cc41076](https://github.com/TautvydasDerzinskas/Thingport/commit/cc4107694aa0f35a234099a1fabaa840663cd29e))

# thingport-frontend-v1.0.0 (2026-10-17)


### Bug Fixes

* 3d preview not centering multi plate models ([ca81dbb](https://github.com/TautvydasDerzinskas/Thingport/commit/ca81dbbb2b3f4f1d8b8b32049a866894d4c908f7))
* 3mf model preview default to proper solid ([46b8687](https://github.com/TautvydasDerzinskas/Thingport/commit/46b8687d1d25c7b62307340b28108fe8966fa269))
* add missing labels for admin logs ([94ea609](https://github.com/TautvydasDerzinskas/Thingport/commit/94ea609e9e8d1a5c8f9b71b7a3806e264855d30e))
* add website links in few places ([420bb28](https://github.com/TautvydasDerzinskas/Thingport/commit/420bb28764847ea943bb7ec3cb64a241410a8c64))
* adjust downloads page ([58c773b](https://github.com/TautvydasDerzinskas/Thingport/commit/58c773b955131af5a4ae8e9c3d9ccc4255f23d8b))
* **ai:** disable categorization when last model is deleted ([bfc3fa0](https://github.com/TautvydasDerzinskas/Thingport/commit/bfc3fa0d72f86eeb508031a2457c9574a4421eca))
* allow replacing a model's only file in the edit dialog ([fc3f3ef](https://github.com/TautvydasDerzinskas/Thingport/commit/fc3f3efd48b9e926549773610e9d218780a28f21))
* allow slow API requests through nginx and explain proxy errors ([4d4d220](https://github.com/TautvydasDerzinskas/Thingport/commit/4d4d2209e69eea1b317af44d06151ee3a452ecbd))
* correct multi-part 3MF previews and stop risky in-browser fallback ([65236c5](https://github.com/TautvydasDerzinskas/Thingport/commit/65236c5803b0624eced5fea069cd9594abeeeade))
* couple minor UX issues ([840c8a4](https://github.com/TautvydasDerzinskas/Thingport/commit/840c8a4a1f4e8fda98d95da6462edcc7d6cefa67))
* couple ux improvements ([030b155](https://github.com/TautvydasDerzinskas/Thingport/commit/030b1553e170b75c46766ee285dad21f0608e957))
* couple UX issues ([2afd1cc](https://github.com/TautvydasDerzinskas/Thingport/commit/2afd1cc7138ced249732d022dabfeef943ba4d9d))
* dark theme ([c40639f](https://github.com/TautvydasDerzinskas/Thingport/commit/c40639fe6ef396d7d83bdaabbef96d29b266db99))
* dark theme info box colors ([d4ea294](https://github.com/TautvydasDerzinskas/Thingport/commit/d4ea294dd92daa0c454407a84d26c5124c0a1e61))
* distinguish Thingiverse rate limits from auth errors and add AI run logging ([c5e5ab4](https://github.com/TautvydasDerzinskas/Thingport/commit/c5e5ab460e336e2b4eb071f8928d77b96cc36ea4))
* ensure no breaking change for services deployed separately ([18d98fc](https://github.com/TautvydasDerzinskas/Thingport/commit/18d98fcc1ab493f2ba95df259afb3dcfe8ed2953))
* few minor ui issues ([2f2d850](https://github.com/TautvydasDerzinskas/Thingport/commit/2f2d85018e655973526ad9e860098f1ee956fa22))
* few minor ui issues in dark theme ([91ce40f](https://github.com/TautvydasDerzinskas/Thingport/commit/91ce40f9ffa47dc5cc073147829c798661c94977))
* file labels in 3d preview ([1fa98a8](https://github.com/TautvydasDerzinskas/Thingport/commit/1fa98a830ec360e551895ad5373693d12a07c3ab))
* folder/category switch overridden by late server response ([b5ba52d](https://github.com/TautvydasDerzinskas/Thingport/commit/b5ba52d8bf0d945d3d5ee663528c5868ea271298))
* grid column changes responsive ([6df320f](https://github.com/TautvydasDerzinskas/Thingport/commit/6df320f106ac6cff83bf271a335130b500d20fce))
* import issues ([0d1efdb](https://github.com/TautvydasDerzinskas/Thingport/commit/0d1efdba02149f00ac3d0aca279cbe35e7b1e97e))
* **import:** stop flagging models that mention robots as a MakerWorld CAPTCHA, and let a manual retry try again ([#18](https://github.com/TautvydasDerzinskas/Thingport/issues/18)) ([d70dcfe](https://github.com/TautvydasDerzinskas/Thingport/commit/d70dcfeac2c788686728598c6d3c61b9f4cce369))
* improve bookmarks ui ([01f8812](https://github.com/TautvydasDerzinskas/Thingport/commit/01f8812cef9abf45824038d735eed6d9b2d9f731))
* improve model item favorite icon ([25347ba](https://github.com/TautvydasDerzinskas/Thingport/commit/25347ba224cde6a793ec45679593f95906d18dac))
* increase size of logos ([0d4b6bc](https://github.com/TautvydasDerzinskas/Thingport/commit/0d4b6bc085a93800794164cc79fad10876d84811))
* make storage template collection and creator tokens reflect real data ([32710f2](https://github.com/TautvydasDerzinskas/Thingport/commit/32710f25e7b1011b9dc85bbbb67d403f6381a14a))
* Makerworld import issues + allowing import different profiles ([303ab91](https://github.com/TautvydasDerzinskas/Thingport/commit/303ab918ea9b1f2d6866baf89f11b601364a1a36))
* minor adjustments in regards of import redirects and authors ([f187b9f](https://github.com/TautvydasDerzinskas/Thingport/commit/f187b9f25ec2cadf12ca03430c601ec0077b27bc))
* minor adjustments to dark theme ([e9ac4f9](https://github.com/TautvydasDerzinskas/Thingport/commit/e9ac4f97764fc4dcc5939b7d5db1eb9e3bf3b2b3))
* minor fixes along admin ([75de79c](https://github.com/TautvydasDerzinskas/Thingport/commit/75de79c4bcf6cc30bd79739bc8ff729718088244))
* minor fixes in UI ([f93bfc7](https://github.com/TautvydasDerzinskas/Thingport/commit/f93bfc7db4de24d07d03d30cfa51d988a87f76da))
* minor UX improvements for AI ([0b89ad9](https://github.com/TautvydasDerzinskas/Thingport/commit/0b89ad962f66c8138803fecd7172fb8edfe737cf))
* model category reload flickering ([cdd2525](https://github.com/TautvydasDerzinskas/Thingport/commit/cdd2525085de0d8bcf846b29160be907d237a8ae))
* **models:** stop the hidden preview renderer from blocking description clicks ([#13](https://github.com/TautvydasDerzinskas/Thingport/issues/13)) ([7690721](https://github.com/TautvydasDerzinskas/Thingport/commit/76907212d475bb9c03604ae5edd1b6b383311d27)), closes [#12](https://github.com/TautvydasDerzinskas/Thingport/issues/12)
* open in slicer now provides a choice of available files ([f3b3fb7](https://github.com/TautvydasDerzinskas/Thingport/commit/f3b3fb78e37314c4e0e01257f1dd76f208be3008))
* prevent loading all thumbnails in import modal at once ([06fab0a](https://github.com/TautvydasDerzinskas/Thingport/commit/06fab0a37ba9354d120f15d76d6cb00eaf207d24))
* profile menu chips ([f903abc](https://github.com/TautvydasDerzinskas/Thingport/commit/f903abcd293b77adce74f0d786b6fa462ff4ef3b))
* sticky top ([7c411c9](https://github.com/TautvydasDerzinskas/Thingport/commit/7c411c9db9bcc0c61661a98667e6364f1bf6ec0b))
* stl plate preview thumbnails + add them to downloads modal ([56f842e](https://github.com/TautvydasDerzinskas/Thingport/commit/56f842ed6fdc517d4ce7174faa0d61143d216744))
* topbar + model info box stickiness ([f737c04](https://github.com/TautvydasDerzinskas/Thingport/commit/f737c0480b609b726e5a0a7f4e1639c13de2286c))
* various small UI issues ([8ba368e](https://github.com/TautvydasDerzinskas/Thingport/commit/8ba368e209c7d56e4ee48e5bf042e777f19d5b0a))


### Features

* **3d-viewer:** improve ui and ux, fix flickering ([eb0b987](https://github.com/TautvydasDerzinskas/Thingport/commit/eb0b9876cfd75da3a40545d54cdc15a36cea1efe))
* ability to link multiple AIs ([56f173a](https://github.com/TautvydasDerzinskas/Thingport/commit/56f173a20b574014f5a29c6c8bbcc38f71c3dda8))
* add ability to enable catpcha ([6a6a87e](https://github.com/TautvydasDerzinskas/Thingport/commit/6a6a87e38d8a8b65edf137171dfb6ff15dde3976))
* add additional 3D preview toggable options ([58e3c72](https://github.com/TautvydasDerzinskas/Thingport/commit/58e3c7296e533beefecb5c170ae106221eaf5926))
* add admin job to refetch all user descriptions ([0cc27c9](https://github.com/TautvydasDerzinskas/Thingport/commit/0cc27c9eb618154c477dac5bd9cb1361eb7d291c))
* add Anycubic Slicer Next, Elegoo Slicer and Snapmaker Orca slicer options ([9dd3e69](https://github.com/TautvydasDerzinskas/Thingport/commit/9dd3e693e09efadb958b7ed31713310aad99f9c8))
* add author hover popover preview card ([864ec1c](https://github.com/TautvydasDerzinskas/Thingport/commit/864ec1cacdcf85a2f49a3ac64054178739ee36c5))
* add author linking admin trigger ([2a3434f](https://github.com/TautvydasDerzinskas/Thingport/commit/2a3434f126a92eb44e4ee633394146e8942f2a9a))
* add author page ([45b6bac](https://github.com/TautvydasDerzinskas/Thingport/commit/45b6bac574c69e376f982c18c71f7a3306176cd0))
* add browser icons to downloads view ([3716ea3](https://github.com/TautvydasDerzinskas/Thingport/commit/3716ea393c45aa9af5a48fa9d5af9afc718a42e9))
* add captcha options for changing password and email ([21f91d6](https://github.com/TautvydasDerzinskas/Thingport/commit/21f91d62758e894488a18663adecc998f1a207a6))
* add category banned and update ui for sorting ([b4e4c2a](https://github.com/TautvydasDerzinskas/Thingport/commit/b4e4c2aa9b2dffc1067f75fe31fe722cce629c34))
* add collections ([b5568d3](https://github.com/TautvydasDerzinskas/Thingport/commit/b5568d35e61734f18504ddf697a8a78bf5521da6))
* add consume folder support ([e22f579](https://github.com/TautvydasDerzinskas/Thingport/commit/e22f57903f3c3f564e92a085eef99c4877127723))
* add different logo variations for special occasions ([2dbc920](https://github.com/TautvydasDerzinskas/Thingport/commit/2dbc92035ddd53f911aadb0c08d8ff4b2acb8f69))
* add first version of search ([83e0beb](https://github.com/TautvydasDerzinskas/Thingport/commit/83e0bebf45836017c3181b7ded881153b7e84451))
* add layout subtitle ([907c342](https://github.com/TautvydasDerzinskas/Thingport/commit/907c342bff57327263c8b07dd6d667b7b2c9f7f0))
* add model title to details box ([8f1ca1f](https://github.com/TautvydasDerzinskas/Thingport/commit/8f1ca1fc4a65125df0163b42793d418e5510e64c))
* add proper auth ([be45bac](https://github.com/TautvydasDerzinskas/Thingport/commit/be45bacbea7e313253c4cccc0a3dc633ad3b2876))
* add react skeleton loading bits ([b15adb0](https://github.com/TautvydasDerzinskas/Thingport/commit/b15adb087bcd2df7e6f341029fd687264733582a))
* add rich text formatting toolbar to model descriptions ([d49d7c9](https://github.com/TautvydasDerzinskas/Thingport/commit/d49d7c99196633d85b7ae3d375edd5f45e919829))
* add sanitized bambu 3mf open option ([0d8cd62](https://github.com/TautvydasDerzinskas/Thingport/commit/0d8cd62fa7837875591cad5bd58bd968bd7862e1))
* add setting to customize dashboard model thumbnail appearance ([163d73f](https://github.com/TautvydasDerzinskas/Thingport/commit/163d73f2a79b6e1a5c3721b996aef7c8310c93bf))
* add slicer bridge ([96e41e3](https://github.com/TautvydasDerzinskas/Thingport/commit/96e41e3b2d516f60e9ca87435aa9622e4309b9e1))
* add sorting and ect ([312c6be](https://github.com/TautvydasDerzinskas/Thingport/commit/312c6be706ec3f49356f71cb933bc78d0d64b71e))
* add system adaptive theme ([6e7323d](https://github.com/TautvydasDerzinskas/Thingport/commit/6e7323d78e0d3f9b45c5fdf82be54a0b97155c98))
* add tags route ([6990c2f](https://github.com/TautvydasDerzinskas/Thingport/commit/6990c2ff9f200ebd27c4deaafd47e0c3867b849c))
* add to collections modals ([1d8443e](https://github.com/TautvydasDerzinskas/Thingport/commit/1d8443e069a3bce13692f1d64cd071f8c6edf46c))
* add users activity page ([6533781](https://github.com/TautvydasDerzinskas/Thingport/commit/6533781a2141e720e953089a5fd55c2ddc5c4685))
* admin menu updates ([77cf0ab](https://github.com/TautvydasDerzinskas/Thingport/commit/77cf0ab69fcee2a2005a8379aaa8be6776a78a32))
* admin panel remake ([2bce5a2](https://github.com/TautvydasDerzinskas/Thingport/commit/2bce5a20497e8523f9d73fba83e30c3cb2f1917f))
* admin sidebar change and system health check view ([#48](https://github.com/TautvydasDerzinskas/Thingport/issues/48)) ([92161f8](https://github.com/TautvydasDerzinskas/Thingport/commit/92161f8cf801ea57ac229cf91e07190417e7b216))
* administration settings remake + OIDC support ([#49](https://github.com/TautvydasDerzinskas/Thingport/issues/49)) ([9a22386](https://github.com/TautvydasDerzinskas/Thingport/commit/9a2238691d8b079adf7bfb4becebc9cf01cb6cad))
* **admin:** manage user roles and delete users, with an instance owner ([9d41c4d](https://github.com/TautvydasDerzinskas/Thingport/commit/9d41c4dee3333677b964d2d0baede8ce45d5aa45))
* AI features split, categorisation UX updates ([e542cc4](https://github.com/TautvydasDerzinskas/Thingport/commit/e542cc4473cb57ad5281b06d15518e10ade8f843))
* **ai:** accept the provider base URL with or without /v1 ([29c54ba](https://github.com/TautvydasDerzinskas/Thingport/commit/29c54bac117077e9ee2dabed068baf6dfb56386b))
* **AI:** add improved descriptions ([97f17e4](https://github.com/TautvydasDerzinskas/Thingport/commit/97f17e4fa35aa03db4ce8ac17b8419100efc333c))
* allow bookmarking collections ([4f40803](https://github.com/TautvydasDerzinskas/Thingport/commit/4f408031b43d97e7040df21ddbbf259bfce65456))
* allow disabling registrations + invitation system ([91ffbf5](https://github.com/TautvydasDerzinskas/Thingport/commit/91ffbf5441dec0bedde4fd901c1bdca18a2b7267))
* allow downloading collection and tag models in bulk ([d3c651c](https://github.com/TautvydasDerzinskas/Thingport/commit/d3c651c05d2fa0e16f55546189cd5965997fd216))
* allow import thingiverse likes & collections ([ac32d03](https://github.com/TautvydasDerzinskas/Thingport/commit/ac32d03071d139ec4a8bdaed0017686cd68d700f))
* allow multiple meta category ids ([8450885](https://github.com/TautvydasDerzinskas/Thingport/commit/8450885ea19df6e505c6b3d5c0f3f061c462b09a))
* allow open in Cura slicer ([e84fbca](https://github.com/TautvydasDerzinskas/Thingport/commit/e84fbca5f9bfc2040c86cb07ffe421c75bffd212))
* allow toggling off author previews per user ([711ece0](https://github.com/TautvydasDerzinskas/Thingport/commit/711ece0f62bff1c93f951024f5f98bac582e7dd2))
* anable complex model simplification ([7464583](https://github.com/TautvydasDerzinskas/Thingport/commit/746458378052fa228465261cceca1a71dea58c34))
* **api-tokens:** add per-user API tokens with generation and revocation ([469641d](https://github.com/TautvydasDerzinskas/Thingport/commit/469641de181b76bf463357548fa314b777ab1f4d))
* **auth:** add password reset flow ([3a05fae](https://github.com/TautvydasDerzinskas/Thingport/commit/3a05fae555d3a553196487930f636ade4f9348e8))
* author linking and other minor author changes ([589a5f4](https://github.com/TautvydasDerzinskas/Thingport/commit/589a5f464abdd675afe1ef8f63fe2ed843823043))
* back to top button ([b60fbd8](https://github.com/TautvydasDerzinskas/Thingport/commit/b60fbd8092ee421b430235ee994fb73259a19455))
* browse private collections functionality ([b619084](https://github.com/TautvydasDerzinskas/Thingport/commit/b619084be7ed060d02cd6ba473a196e7ba0859de))
* bulk feature changes ([7d18539](https://github.com/TautvydasDerzinskas/Thingport/commit/7d185395a355f327472652a054ba4a6a01800ba6))
* **categories:** add toggle between categories and folders ([33400fa](https://github.com/TautvydasDerzinskas/Thingport/commit/33400fa12803e1e7588a13fb200061b916062b80))
* **categories:** allow moving subcategories between parent categories ([172270f](https://github.com/TautvydasDerzinskas/Thingport/commit/172270fce81f4f713b295bde33e3bd853fcbc582))
* **categories:** allow unlimited depth of categories ([04f3106](https://github.com/TautvydasDerzinskas/Thingport/commit/04f3106ce84f94c92a08b42fa2546c4e050c1f98))
* categorize models with an OpenAI-compatible AI provider ([#11](https://github.com/TautvydasDerzinskas/Thingport/issues/11)) ([708a938](https://github.com/TautvydasDerzinskas/Thingport/commit/708a93822a40a69249232f52de8296006c33b7ae))
* chrome estensions Thingport grab ([7d53efb](https://github.com/TautvydasDerzinskas/Thingport/commit/7d53efb785469248b7d3be20fbf5af499a062090))
* collection impoort ([031cdf3](https://github.com/TautvydasDerzinskas/Thingport/commit/031cdf39902e212e24e0cb74d3cdbb8e7450a3a6))
* **collection-sync:** allow syncing collections with provider collections ([ef9152d](https://github.com/TautvydasDerzinskas/Thingport/commit/ef9152df6cd0edee4fff8355434c9e2e09f73731)), closes [#10](https://github.com/TautvydasDerzinskas/Thingport/issues/10)
* **collections:** add sync indicator to collection toolbar ([2ac5a4c](https://github.com/TautvydasDerzinskas/Thingport/commit/2ac5a4cd048537cf6ffa1585f415dde0336da610))
* **collections:** turn sync on from Thingport, picking the provider's collection ([1131700](https://github.com/TautvydasDerzinskas/Thingport/commit/1131700ec5eb53801a85c842143717c66696d8d8))
* dashboard implementation ([cf5c8a9](https://github.com/TautvydasDerzinskas/Thingport/commit/cf5c8a958462bb0193379966696aa11935d72d1b))
* **dashboard:** add clock, weather, and featured-model widgets ([c71154a](https://github.com/TautvydasDerzinskas/Thingport/commit/c71154a83eb897122488a7c619cf38732eb4be44))
* **dashboard:** make dashboard panes toggleable ([3d1c851](https://github.com/TautvydasDerzinskas/Thingport/commit/3d1c851ad7baa007f883499d310c438f97c2b264))
* default categories for new users ([cefc27f](https://github.com/TautvydasDerzinskas/Thingport/commit/cefc27f23fd25e9693bcdc0f43b3e1b9c11f646c))
* eabling opening model ([4d61c90](https://github.com/TautvydasDerzinskas/Thingport/commit/4d61c902e6fcebd3cc49e65ffd8ca5e4ab5f0193))
* edit model functionality ([37ac318](https://github.com/TautvydasDerzinskas/Thingport/commit/37ac318e40dff826d6081657cb59e4f3c30a4b5e))
* enable preview image slideshow on model item hover ([63133eb](https://github.com/TautvydasDerzinskas/Thingport/commit/63133ebd158038abca2b1dfa20fb5b814b331d7d))
* enable right click on AI feature ([e07eb41](https://github.com/TautvydasDerzinskas/Thingport/commit/e07eb41168ca23b02a5a2d9e05b0a8c4182866dd))
* extend dashboard settings with layouts ([2813237](https://github.com/TautvydasDerzinskas/Thingport/commit/2813237e037c9559b2d4beb161afffed5628c4b0))
* **extension:** automate publishing to Chrome Web Store ([e37073c](https://github.com/TautvydasDerzinskas/Thingport/commit/e37073cf531e55c15f917cf44e6595dc29d661af))
* **extension:** improve loading messaging + make queue admin-only ([67a31cc](https://github.com/TautvydasDerzinskas/Thingport/commit/67a31cc94052fda9faf1daf831b6fbf5ce7b53e9))
* FireFox browser extension build ([523916d](https://github.com/TautvydasDerzinskas/Thingport/commit/523916d2b16c401184d86230fe9246d01db50919))
* **flaresolverr:** make URL configurable in admin settings ([5fa6c40](https://github.com/TautvydasDerzinskas/Thingport/commit/5fa6c403247e497c0dece4e8e3e1d28d1e25b484))
* import all designer or all MakerWorld print profiles of a model ([101aa03](https://github.com/TautvydasDerzinskas/Thingport/commit/101aa03f9c7526287847afd60d8733dfb0125db5))
* import author details from makerworld ([b16c27b](https://github.com/TautvydasDerzinskas/Thingport/commit/b16c27bc1e4f107598824814a406043478ec609f))
* improve collection boxes ui ([0972899](https://github.com/TautvydasDerzinskas/Thingport/commit/097289985266fbfa058832d149ebc5803bb2538c))
* improve import modal ([dd2652d](https://github.com/TautvydasDerzinskas/Thingport/commit/dd2652db08b395a194f9033e584b7e2e4958745c))
* improve model details page ([d5db3d3](https://github.com/TautvydasDerzinskas/Thingport/commit/d5db3d3b18ca7844f4b2abda687b78757d8c0302))
* initial commit ([a8fef7d](https://github.com/TautvydasDerzinskas/Thingport/commit/a8fef7d4913d1096beaabc4cd78b9c3a6b7d3c86))
* link import queue with an admin page and send-to-queue in the extension, plus update from source ([#6](https://github.com/TautvydasDerzinskas/Thingport/issues/6)) ([96da36a](https://github.com/TautvydasDerzinskas/Thingport/commit/96da36ae7999ab5c91bf076a727922a0dbdad0ec))
* **logo:** add seasonal logo to website with glob-based loading ([d0a1674](https://github.com/TautvydasDerzinskas/Thingport/commit/d0a167461f70ad3958d0aa08dafb1b6cc803de77))
* make print count be more interactive ([8e4f7dd](https://github.com/TautvydasDerzinskas/Thingport/commit/8e4f7ddf47de719b4da95753e1741e97f5de353c))
* make Thingport installable ([53dcacf](https://github.com/TautvydasDerzinskas/Thingport/commit/53dcacfc09fc4b7a26c8d9c9f23c0ba7e83ae3f4))
* make ttl configurable in admin ([6c66e7b](https://github.com/TautvydasDerzinskas/Thingport/commit/6c66e7b615e4ebb8d18feea00330636b533fdad7))
* new favourites toggler ([0a0dfd5](https://github.com/TautvydasDerzinskas/Thingport/commit/0a0dfd5f40bab7732cfeda1eb7e0925369654eb8))
* **notifications:** reinvent notifications ([1408b09](https://github.com/TautvydasDerzinskas/Thingport/commit/1408b09c5989499b38ee0effd1b7c29661a233a5))
* printables importing ([47a0ddd](https://github.com/TautvydasDerzinskas/Thingport/commit/47a0dddf9337e2624505bc2acf3be5e6e9b1033a))
* rebrand from PrintStash to Thingport ([56de86d](https://github.com/TautvydasDerzinskas/Thingport/commit/56de86d5b5367fe593587bee73c1ca730e356ae5))
* remake profile page and add configuration modal ([049efde](https://github.com/TautvydasDerzinskas/Thingport/commit/049efdedb6c4b759db7b93f7d2d282c72251d716))
* **search:** add ability to load search active views ([90a9942](https://github.com/TautvydasDerzinskas/Thingport/commit/90a9942d1b9966bdcf0558e8d5b986af79a625bf))
* **search:** add option to see all results ([ad27e95](https://github.com/TautvydasDerzinskas/Thingport/commit/ad27e950a9048a4e50ab67196fbd42d61db86f89))
* **search:** improve search UX and results ([ddcd3c7](https://github.com/TautvydasDerzinskas/Thingport/commit/ddcd3c785ce4bd1616982d417e145b75a28fd491))
* show available models in model input ([8718d82](https://github.com/TautvydasDerzinskas/Thingport/commit/8718d82ab3b4afe0565e0d0a8dddb6de540493fc))
* show model usage in memory size ([2813d47](https://github.com/TautvydasDerzinskas/Thingport/commit/2813d47049817697e3c74ba0db82217c2912111d))
* support Markdown with embedded images in model descriptions ([97f0eea](https://github.com/TautvydasDerzinskas/Thingport/commit/97f0eea4c267612c8b78546d43129550dfac4dc8))
* **sync:** pause syncs while a provider isn't connected, and hand back models blocked by it ([6993a4c](https://github.com/TautvydasDerzinskas/Thingport/commit/6993a4c4231b9e80db9eb13c27ab97fc89e9ac01))
* system notifications updates, Thingport grab in System health check, node 24+ ([#52](https://github.com/TautvydasDerzinskas/Thingport/issues/52)) ([358dfc1](https://github.com/TautvydasDerzinskas/Thingport/commit/358dfc1a03a178115642d41423f40586cd879b90))
* tag route ([0c7d0ec](https://github.com/TautvydasDerzinskas/Thingport/commit/0c7d0ec982d28c57cdb2c8bea07f064e213edab9))
* **tags:** add pagination, thumbnails, and tag deletion ([cdf0a53](https://github.com/TautvydasDerzinskas/Thingport/commit/cdf0a53251e1ef6d507b15735ad3cae7406b00de))
* translated default categories ([dc7ce30](https://github.com/TautvydasDerzinskas/Thingport/commit/dc7ce308c9f42831faaf5395606cf8a09f957fa4))
* various major UI & UX improvements ([7b1f718](https://github.com/TautvydasDerzinskas/Thingport/commit/7b1f718c74485b79c9117469ff35aa4c661f6829))


### Performance Improvements

* **tags:** render tag mosaics on the server and size pages to the screen ([eefbde1](https://github.com/TautvydasDerzinskas/Thingport/commit/eefbde1bb5c64bd0860e2613a79e768a0f0e6891))
